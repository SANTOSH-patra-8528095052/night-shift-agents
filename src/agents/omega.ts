import { readFile, rm } from "node:fs/promises";
import path from "node:path";

import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  defineTool,
  parseAgentWorkflow,
  type AgentSpec,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowRunInput,
  type ModelProvider
} from "@future-agi/omega-core";

import { isRecord, readJsonIfPresent, writeJsonAtomic } from "../core/jobStore.js";
import { findJob, type NightContext } from "./context.js";
import { planNight } from "./planner.js";
import { runStep, type WorkerStep } from "./worker.js";

export interface AgentFiles {
  readonly planner: AgentSpec;
  readonly worker: AgentSpec;
  readonly workflow: AgentWorkflow;
}

export async function loadAgentFiles(projectDir: string): Promise<AgentFiles> {
  const json = async (name: string): Promise<unknown> => JSON.parse(await readFile(path.join(projectDir, name), "utf8"));
  return {
    planner: (await json("omega.agent.json")) as AgentSpec,
    worker: (await json("omega.worker.json")) as AgentSpec,
    workflow: parseAgentWorkflow(await json("omega.workflow.json"))
  };
}

/**
 * The agents' decisions are policy, not opinion, so their model is this rule: call
 * the tool the step names, then report its result. It spends no tokens; Tirion is
 * the only paid model in the system.
 */
export const policyProvider: ModelProvider = {
  id: "night-shift-policy",
  supports: ["text"],
  generate(request) {
    const last = request.messages.at(-1);
    if (last?.role === "tool") {
      return Promise.resolve({ content: typeof last.content === "string" ? last.content : "done" });
    }
    const wanted = typeof last?.content === "string" ? last.content.replaceAll('"', "").trim() : "";
    const tool = request.tools.find((candidate) => candidate.name === wanted);
    if (tool === undefined) return Promise.reject(new Error(`This agent has no tool named ${wanted}`));
    return Promise.resolve({ content: "", toolCalls: [{ id: `call-${wanted}`, name: wanted, arguments: {} }] });
  }
};

const workerTools: Readonly<Record<string, WorkerStep>> = {
  hand_off_job: "handoff",
  claim_job: "claim",
  fix_with_tirion: "patch",
  test_change: "test",
  open_draft_pr: "publish",
  check_quality_gate: "gate",
  mark_ready: "ready"
};

const annotations = { idempotent: true, approval: { mode: "never" } } as const;
const inputSchema = { type: "object", properties: {}, additionalProperties: false };

/** A tool failure must stop the run, not turn into text the agent reads as success. */
interface Failure {
  error: unknown;
}

function createTools(context: NightContext, failure: Failure): ToolRegistry {
  const tools = new ToolRegistry();
  const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      failure.error ??= error;
      throw error;
    }
  };
  tools.register(
    defineTool({
      name: "plan_night",
      description: "Fetch open issues, triage them and queue the safe ones.",
      inputSchema,
      annotations,
      execute: () => guarded(async () => ({ ...(await planNight(context)) }))
    })
  );
  for (const [name, step] of Object.entries(workerTools)) {
    tools.register(
      defineTool({
        name,
        description: `Run the ${step} step for the current job.`,
        inputSchema,
        annotations,
        execute: (_input, call) =>
          guarded(async () => {
            const issueKey = call.metadata?.issueKey;
            if (typeof issueKey !== "string" || failure.error !== undefined) return { step, status: "skipped" };
            return { ...(await runStep(context, issueKey, step)) };
          })
      })
    );
  }
  return tools;
}

function isCheckpoint(value: unknown): value is AgentWorkflowCheckpoint {
  return isRecord(value) && typeof value.id === "string" && Array.isArray(value.nextNodeIds) && isRecord(value.state);
}

export interface Agents {
  plan(): Promise<void>;
  /** Runs, or after a restart continues, the workflow for one job's current attempt. */
  work(issueKey: string): Promise<void>;
}

type Execute = (workflow: AgentWorkflow, input: AgentWorkflowRunInput, file: string) => Promise<void>;

/** Runs a workflow, saving each checkpoint so that a restart continues after the last finished step. */
function createExecutor(context: NightContext, files: AgentFiles): Execute {
  const failure: Failure = { error: undefined };
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(policyProvider),
    tools: createTools(context, failure)
  });

  return async (workflow, input, file) => {
    failure.error = undefined;
    const runner = new AgentWorkflowRunner({
      runtime,
      agents: [files.planner, files.worker],
      journal: false,
      onEvent: async (event): Promise<void> => {
        const checkpoint = event.checkpoint;
        // A checkpoint taken after a failed tool would skip that step on resume.
        if (event.kind !== "workflow.checkpointed" || checkpoint === undefined || failure.error !== undefined) return;
        await writeJsonAtomic(file, checkpoint);
      }
    });
    const saved = await readJsonIfPresent(file);
    const resumable = isCheckpoint(saved) && saved.phase === "after_superstep" && saved.nextNodeIds.length > 0;
    const output = resumable
      ? await runner.resume(workflow, input, { checkpoint: saved })
      : await runner.run(workflow, input);
    // The captured error is the tool's own, so it is rethrown unchanged.
    if (failure.error !== undefined) throw toError(failure.error);
    if (output.status !== "succeeded") throw new Error(`Workflow ${workflow.id} ended ${output.status}`);
    await rm(file, { force: true });
  };
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

const planWorkflow: AgentWorkflow = {
  id: "night-shift-plan",
  name: "Night Shift plan",
  entryNodeIds: ["input"],
  outputNodeId: "final",
  nodes: [
    { id: "input", kind: "input" },
    { id: "plan", kind: "agent", config: { agentId: "planner", input: "plan_night" } },
    { id: "final", kind: "output" }
  ],
  edges: [
    { id: "e1", source: "input", target: "plan" },
    { id: "e2", source: "plan", target: "final" }
  ]
};

export function createAgents(context: NightContext, files: AgentFiles): Agents {
  const execute = createExecutor(context, files);
  const checkpoint = (name: string): string => path.join(context.runDir, "checkpoints", `${name}.json`);
  return {
    plan: (): Promise<void> =>
      execute(planWorkflow, { input: "plan", metadata: { runId: context.runId } }, checkpoint("plan")),
    work: (issueKey): Promise<void> => {
      const attempt = String(findJob(context.store, issueKey).attempts + 1);
      const input = { input: issueKey, metadata: { runId: context.runId, issueKey } };
      return execute(files.workflow, input, checkpoint(`${issueKey}.a${attempt}`));
    }
  };
}
