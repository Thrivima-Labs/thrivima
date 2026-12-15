/**
 * "Do it for me": a lesson step's demo, run the way the Assistant works.
 * Tool calls go through an AgentTransaction and the Assistant's toolset
 * (validated, rebuilt and verified as they come), so a step's calls land as
 * one undo step labelled "Lesson: …", or not at all. Commands, document ops
 * and clicks run in order between them.
 *
 * The app runs it against the open Component (runDemoInApp); the lesson
 * tests run every demo against fakeStudio, so a wrong tool or argument fails
 * CI, not a learner. Loaded with the first demo, not with the page.
 */
import type { ToolResult } from "@graphicad/ai-core";
import { AgentTransaction } from "../../ai/agent/transaction";
import { buildToolset } from "../../ai/agent/toolset";
import type { AgentHost } from "../../ai/agent/host";
import { resolvePlaceholders } from "../../ai/agent/scripted";
import type { Document, Op } from "../../doc/types";
import type { CoachTarget } from "../coach";
import type { DemoCall, DemoContext } from "../lessons/types";

export interface DemoEnv {
  host: AgentHost;
  doc(): Document;
  /** The lesson's tab id. */
  tab: string;
  apply(op: Op, label: string): boolean;
  /** Runs an app command; false when it is not available (the app may wait a little for it first). */
  command(id: string, args?: unknown): boolean | Promise<boolean>;
  click(target: CoachTarget): boolean;
}

export class DemoError extends Error {}

const errorOf = (r: ToolResult) => String((r as { error?: unknown }).error ?? "the step failed");

export async function runDemo(calls: readonly DemoCall[], label: string, env: DemoEnv): Promise<void> {
  const results: unknown[] = [];
  let tx: AgentTransaction | null = null;
  let tools: ReturnType<typeof buildToolset> | null = null;
  const ctx = (): DemoContext => ({ results, doc: env.doc(), tab: env.tab });
  const flush = () => {
    if (!tx) return;
    const done = tx.commit(`Lesson: ${label}`);
    tx = null;
    tools = null;
    if (!done) throw new DemoError(`${label}: the document did not take the change.`);
  };
  try {
    for (const call of calls) {
      if ("tool" in call) {
        if (!tx) {
          try {
            await env.host.waitIdle();
          } catch {
            /* the host keeps its last result */
          }
          tx = new AgentTransaction(env.host, { allowDestructive: () => false });
          tools = buildToolset(tx);
        }
        const raw = typeof call.args === "function" ? (call.args as (c: DemoContext) => unknown)(ctx()) : (call.args ?? {});
        const r = await tools!.run(call.tool, resolvePlaceholders(raw, results) as Record<string, unknown>);
        if (!r.ok) throw new DemoError(`${label}: ${errorOf(r)}`);
        results.push(r);
        continue;
      }
      flush();
      if ("run" in call) {
        results.push(await call.run(ctx()));
        continue;
      }
      // A command that is off now, or a control that is not on screen, fails the step out loud: a step
      // that silently did nothing would leave Show me waiting for a check that can never pass.
      if ("command" in call) {
        if (!(await env.command(call.command, call.args))) throw new DemoError(`${label}: “${call.command}” can't run right now.`);
      } else if ("op" in call) {
        if (!env.apply(call.op(ctx()), `Lesson: ${label}`)) throw new DemoError(`${label}: the document did not take the change.`);
      } else if (!env.click(call.click)) throw new DemoError(`${label}: the control to press isn't on screen.`);
    }
    flush();
  } catch (e) {
    (tx as AgentTransaction | null)?.rollback();
    throw e instanceof DemoError ? e : new DemoError(`${label}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * A read-only model tool for the voice tutor (list_features, measure…): run
 * in a transaction that is always rolled back, so it can never change the
 * document, whatever it is asked.
 */
export async function runReadTool(host: AgentHost, name: string, args: Record<string, unknown>, allowed: readonly string[]): Promise<Record<string, unknown>> {
  if (!allowed.includes(name)) return { ok: false, error: `${name} is not available to the tutor: it reads the model, it does not change it.` };
  const tx = new AgentTransaction(host, { allowDestructive: () => false });
  try {
    const r = await buildToolset(tx).run(name, args);
    const { image: _image, ...rest } = r as ToolResult & { image?: unknown };
    void _image;
    return rest;
  } finally {
    tx.rollback();
  }
}
