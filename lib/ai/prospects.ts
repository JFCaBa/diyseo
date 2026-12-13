import { ZodError, type ZodType, type ZodTypeDef } from "zod";

import {
  buildProspectAssessmentSystemPrompt,
  buildProspectAssessmentUserPrompt,
  buildProspectQueriesSystemPrompt,
  buildProspectQueriesUserPrompt,
  buildProspectReplySystemPrompt,
  buildProspectReplyUserPrompt
} from "@/lib/ai/prompts";
import type { ProspectAssessmentContext, ProspectQueriesContext, ProspectReplyContext } from "@/lib/ai/types";
import { ProspectAssessmentSchema, ProspectQueriesSchema, ProspectReplyClassSchema, type ReplyClassValue, type ProspectAssessment, type ProspectProfileSuggestionAI } from "@/lib/validations";

type RequestJson = (systemText: string, userText: string) => Promise<unknown>;

/** One request; an answer that breaks the schema is retried once with what was wrong. */
async function requestValidated<T>(requestJson: RequestJson, schema: ZodType<T, ZodTypeDef, unknown>, system: string, user: string): Promise<T> {
  const first = schema.safeParse(await requestJson(system, user));
  if (first.success) return first.data;
  const issues = first.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  const second = await requestJson(system, `${user}\n\nYour JSON was invalid: ${issues}. Return the corrected JSON only.`);
  const parsed = schema.safeParse(second);
  if (!parsed.success) throw new ZodError(parsed.error.issues);
  return parsed.data;
}

export function requestProspectAssessment(requestJson: RequestJson, context: ProspectAssessmentContext): Promise<ProspectAssessment> {
  return requestValidated(
    requestJson,
    ProspectAssessmentSchema,
    buildProspectAssessmentSystemPrompt(context),
    buildProspectAssessmentUserPrompt(context)
  );
}

export function requestProspectQueries(
  requestJson: RequestJson,
  context: ProspectQueriesContext
): Promise<ProspectProfileSuggestionAI> {
  return requestValidated(requestJson, ProspectQueriesSchema, buildProspectQueriesSystemPrompt(context), buildProspectQueriesUserPrompt());
}

export async function requestProspectReplyClass(requestJson: RequestJson, context: ProspectReplyContext): Promise<ReplyClassValue> {
  const out = await requestValidated(requestJson, ProspectReplyClassSchema, buildProspectReplySystemPrompt(), buildProspectReplyUserPrompt(context));
  return out.replyClass;
}
