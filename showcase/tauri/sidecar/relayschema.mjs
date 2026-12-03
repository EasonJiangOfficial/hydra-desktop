import { z } from "zod";
import { hardTagSchema } from "./hard-limits";
import { BILLING_MODES, EFFORTS, FALLBACKS } from "./models";

/**
 * The relay wire contract (W3 contract and its fixes, 2026-11-22): the ONE source of every shape and
 * limit the Mac posts. The server validates with these; Hydra Desktop copies this file verbatim into
 * its tests (and its event validation), so a shape mismatch fails a test on both sides.
 * Keep the schema in plain JavaScript syntax for the matching Desktop .mjs modules.
 */

export const LIMITS = Object.freeze({
  textDelta: 8000,
  toolName: 64,
  toolSummary: 500,
  confirmSummary: 500,
  errorMessage: 1000,
  errorCode: 64,
  panelValue: 100,
  selector: 200,
  href: 500,
  batch: 500,
  instruction: 4000,
  inputText: 8000,
});

/** The URL params the shared kit DetailDrawer reads (DESIGN.md section 7). */
export const panelParamSchema = z.enum(["tx", "day", "account", "task", "goal", "deal", "category", "routine", "taxline", "note", "exercise", "template", "workout", "event", "business", "avatar"]);
export const PANEL_PARAMS = panelParamSchema.options;
/** The scope: "all" or any entity slug (businesses the owner adds, 0170_businesses.sql). */
export const scopeSchema = z.string().regex(/^(all|[a-z0-9][a-z0-9-]{0,39})$/, "all, or an entity slug");
/** The seeded scopes. Any entity slug also passes scopeSchema. */
export const SCOPES = Object.freeze(["all", "personal", "ugc"]);

const PATH_BASE = "https://hydra.invalid";

/**
 * A path inside Hydra the agent may send the window to: one leading slash, no scheme or host, no
 * backslash, whitespace or control character (the URL parser drops tabs and newlines, so "/\t/evil.example"
 * would become "//evil.example"), and never an API, auth or login route, the Entertainment player
 * (/entertainment/play/..., and its /dev copy), or an empty path segment (Next collapses //, so it could
 * reach any of these), even after dot segments or percent-encoding. A direct movie request uses the
 * typed playMovie action below and supplies no URL.
 * The one navigate rule: the web's isSafePath (src/components/agent/words.ts) runs this same schema.
 */
export const internalHref = z
  .string()
  .max(LIMITS.href)
  .refine((href) => {
    if (!href.startsWith("/") || href.startsWith("//") || /[\u0000-\u001F\u007F-\u009F\s\\]/.test(href)) return false;
    try {
      const url = new URL(href, PATH_BASE);
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.includes("//")) return false;
      return url.origin === PATH_BASE && !/^\/(api|auth|login)(\/|$)/i.test(pathname) && !/^\/(dev\/)?entertainment\/play(\/|$)/i.test(pathname);
    } catch {
      return false;
    }
  }, "A path inside Hydra, like /money/transactions?tx=...");

export const uiActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("navigate"), href: internalHref, soft: z.literal(true).optional() }).strict(),
  z.object({ kind: z.literal("playMovie"), id: z.number().int().min(1).max(999_999_999), current: z.literal(true).optional() }).strict(),
  z.object({ kind: z.literal("refresh") }).strict(),
  z
    .object({ kind: z.literal("openPanel"), param: panelParamSchema, value: z.string().min(1).max(LIMITS.panelValue).regex(/^[\w-]+$/) })
    .strict(),
  z.object({ kind: z.literal("setScope"), scope: scopeSchema }).strict(),
  z.object({ kind: z.literal("highlight"), selector: z.string().min(1).max(LIMITS.selector) }).strict(),
]);

/** Context is a snapshot from the last model request. The cumulative usage counters below serve billing. */
const tokens = z.int().nonnegative();
export const contextUsageSchema = z.object({
  model: z.string().min(1).max(100),
  used: tokens,
  capacity: tokens.positive(),
  source: z.literal("request").optional(),
  rows: z.partialRecord(z.enum(["messages", "system_prompt", "system_tools", "mcp_tools", "mcp_instructions", "custom_agents", "memory_files", "skills"]), tokens),
  free: tokens.optional(),
  buffer: tokens.optional(),
  compactions: tokens.optional(),
});

export const desktopContextSchema = z.object({
  model: z.string().min(1).max(100),
  usage: contextUsageSchema.nullable(),
  estimatedMessages: tokens.optional(),
  foldCount: tokens,
  foldedAt: tokens.optional(),
  foldStatus: z.enum(["pending", "failed"]).optional(),
});

/** Usage is optional and lenient: older Web servers drop the added context field and still accept done. */
const count = tokens.optional().catch(undefined);
export const usageSchema = z.preprocess(
  (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : undefined),
  z.object({ input_tokens: count, output_tokens: count, cache_read_input_tokens: count, cache_creation_input_tokens: count,
    context: contextUsageSchema.optional().catch(undefined) }).optional(),
);

/** Optional audit context set by the paired relay, outside the model's tool arguments. */
export const ROUTINE_CALL_META = "hydra/routine-call";
/** The originating Hydra window's current pathname, attached by the client outside the model's arguments. */
export const MOVIE_PAGE_META = "hydra/movie-page";
export const routineCallSchema = z.object({ turnId: z.uuid(), claimId: z.uuid(), callId: z.uuid() }).strict();

/** The events a Mac may post: the SSE contract minus `thread` (the server owns threads). */
export const relayEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), delta: z.string().max(LIMITS.textDelta) }).strict(),
  z
    .object({
      type: z.literal("tool"),
      name: z.string().min(1).max(LIMITS.toolName),
      status: z.enum(["start", "done", "error"]),
      summary: z.string().max(LIMITS.toolSummary),
      callId: z.uuid().optional(),
      macLocal: z.literal(true).optional(),
    })
    .strict(),
  z.object({ type: z.literal("ui"), action: uiActionSchema }).strict(),
  z.object({ type: z.literal("confirm"), id: z.uuid(), summary: z.string().min(1).max(LIMITS.confirmSummary), danger: z.boolean(), callId: z.uuid().optional() }).strict(),
  z.object({ type: z.literal("done"), usage: usageSchema }).strict(),
  // Who answered this turn (models.ts). Named routines may follow the original report with an authorized fallback.
  // A negotiated Default fallback carries the requested Brain model captured by its worker before the run.
  z
    .object({
      type: z.literal("model"),
      model: z.string().min(1).max(100),
      effort: z.enum(EFFORTS),
      billing: z.enum(BILLING_MODES).optional(),
      fallback: z.enum(FALLBACKS).optional(),
      requestedModel: z.string().min(1).max(100).optional(),
    })
    .strict(),
  z.object({ type: z.literal("error"), message: z.string().min(1).max(LIMITS.errorMessage), code: z.string().max(LIMITS.errorCode).optional() }).strict(),
]);

/**
 * POST /api/agent/relay/events body. claimId: the claim /relay/next handed out (409 stale_claim once
 * it is not the turn's current claim). seq (optional): this claim's number of the batch's first event
 * (1, 2, ...), so a retried post is stored once. events: at most 500; done or error only last;
 * an empty list is the heartbeat that renews the 60 s lease.
 */
export const relayBatchSchema = z
  .object({
    turnId: z.uuid(),
    claimId: z.uuid(),
    seq: z.number().int().min(1).optional(),
    events: z.array(relayEventSchema).max(LIMITS.batch),
    // 0191: the highest input seq the device pushed into its session (optional; older devices leave it out).
    inputsSeen: z.number().int().min(0).optional(),
  })
  .refine((b) => b.events.every((e, i) => (e.type !== "done" && e.type !== "error") || i === b.events.length - 1), { message: "done or error must be the last event" });

/**
 * 0191, add-on while thinking: what the owner said or typed while the turn ran. Every events answer (batches and
 * heartbeats) carries `inputs` the device has not acknowledged; it pushes each into the running session as an
 * extra user message prefixed ADDED_PREFIX, and sends `inputsSeen` (the highest seq) in its next post. A done sent
 * while some wait past its inputsSeen is held: the answer says "claimed" with them; it answers them, then sends done again.
 */
export const ADDED_PREFIX = "(added while you were working) ";
export const relayInputSchema = z.object({ seq: z.number().int().min(1), text: z.string().min(1).max(LIMITS.inputText) });
/** POST /api/agent/relay/events answer. `inputs` is new and optional: an older server leaves it out. */
export const relayEventsAnswerSchema = z.object({ ok: z.literal(true), status: z.string(), inputs: z.array(relayInputSchema).optional() });
/** POST /api/agent/turn/append body (owner session): words added to the turn in flight. */
export const appendInputSchema = z.object({ turnId: z.uuid(), text: z.string().trim().min(1).max(LIMITS.inputText) });

/**
 * POST /api/agent/relay/approval body: an ask the Mac would show locally becomes the owner's approval.
 * deletion (0200, optional; Hydra Desktop build 4 always sends it): the Mac's own per-action tag, true when the
 * action can delete or lose anything. Approve all runs an ask without the owner only when the Mac declared
 * approveAllDeletionTags and sent deletion false (and danger false); a missing deletion asks.
 * hard (A3): the Mac brain's own verdict on the action, sent on every ask: "money" if it pays, buys, orders, subscribes,
 * sends or transfers money or trades; "credential" if it touches a password, code, key, token, card number, password
 * manager or secret file; "none" otherwise (null or missing: no verdict). The tag only adds: "none" removes nothing,
 * the summary's words and the precise layer still decide too (registry hardMatch). Inside a sub-turn tagged hard
 * "money" every ask is money whatever this says.
 */
export const relayApprovalSchema = z.object({
  turnId: z.uuid(),
  claimId: z.uuid(),
  summary: z.string().trim().min(1).max(LIMITS.confirmSummary),
  danger: z.boolean(),
  deletion: z.boolean().optional(),
  /** A3 hard limit, the Mac's own per-action verdict: "money" always waits for the owner; "credential" is declined at once. */
  hard: hardTagSchema,
});

/**
 * 0200: what a Mac can do, declared on every relay request (GET /relay/next records it for the device; an older Mac
 * sends none, which clears it) and on GET /api/agent/jobs (a risky step approve all let through goes only to a pull
 * that declares it) as JSON in the CAPABILITIES_HEADER header, like {"approveAllDeletionTags":1}.
 * approveAllDeletionTags 1: every approval POST carries `deletion` from its own per-action tag, and for a queued Mac
 * step it asks locally before any deletion-class action. hardTags 1 (A3): every approval POST carries `hard`, the Mac
 * model's verdict on that action ("money" | "credential" | "none"); approve all runs an ask without the owner only
 * with this declared and hard "none" (a missing verdict asks, like a missing deletion). signedIn (models): the services this Mac is signed in to and
 * runs turns on, like ["chatgpt"]; ChatGPT models are pickable only while a live Mac reports "chatgpt".
 * modelRoute 1: honors the claim's immutable model and effort and reports its actual route.
 * vpsQwen 1: a Linux brain can run the private Qwen route and report its pinned model.
 * vpsQwenOnly 1: this brain can poll for Qwen while its other models are unavailable.
 * moviePlayback 1: the client understands typed movie playback actions.
 * Unknown keys and unknown sign-in names are dropped; anything unreadable is {}.
 */
export const CAPABILITIES_HEADER = "x-hydra-capabilities";
export const CHOOSE_MAC_MESSAGE = "Choose a Mac in Computer, then send the task there.";
export const PORTABLE_NATIVE_TOOLS = Object.freeze(["about_roamies", "web_search"]);
export const MAC_SCREEN_TOOLS = Object.freeze(["take_screenshot", "list_windows", "read_window", "act_in_app", "draw", "open", "manage_app"]);
export const PHONE_MAC_TOOLS = Object.freeze([
  ...MAC_SCREEN_TOOLS, "see_photo", "read_file", "list_files", "search_files", "write_file", "list_deleted", "restore_deleted",
  "show_list", "send_agent", "save_skill", "update_job",
]);
export const RELAY_WORKER_FRESH_MS = 45_000;
export const TURN_HEADER = "x-hydra-turn";
export const TURN_CLAIM_HEADER = "x-hydra-turn-claim";
export const LOCAL_ARTIFACT_HEADER = "x-hydra-local-artifact";
export const toolTurnIdSchema = z.uuid().transform((id) => id.toLowerCase());
export const capabilitiesSchema = z.preprocess(
  (v) => {
    try {
      return JSON.parse(String(v));
    } catch {
      return {};
    }
  },
  z
    .object({
      approveAllDeletionTags: z.literal(1).optional().catch(undefined),
      hardTags: z.literal(1).optional().catch(undefined),
      attachments: z.literal(1).optional().catch(undefined),
      modelRoute: z.literal(1).optional().catch(undefined),
      moviePlayback: z.literal(1).optional().catch(undefined),
      routineModels: z.literal(1).optional().catch(undefined),
      phoneMacChoice: z.literal(1).optional().catch(undefined),
      ui: z.literal(1).optional().catch(undefined),
      vpsQwen: z.literal(1).optional().catch(undefined),
      vpsQwenOnly: z.literal(1).optional().catch(undefined),
      ownerFinderOpen: z.literal(1).optional().catch(undefined),
      qwenPreload: z.literal(1).optional().catch(undefined),
      qwenFreshPreload: z.literal(1).optional().catch(undefined),
      // Filtered entry by entry: an unknown name, a non-string or a long list beside "chatgpt" never drops it.
      signedIn: z
        .array(z.unknown())
        .transform((names) => names.filter((n) => n === "chatgpt"))
        .pipe(z.array(z.enum(["chatgpt"])).max(8))
        .transform((known) => (known.length ? known : undefined))
        .optional()
        .catch(undefined),
    })
    .catch({}),
);

/** GET /api/agent/relay/next?slot=: the Mac serves one live turn and one routine turn at a time. */
// Files in a successful, authorized relay claim (not in the event log).
export const ATTACHMENT_WIRE_LIMITS = Object.freeze({
  files: 10,
  binaryBytes: 20 * 1024 * 1024,
  imageBytes: 7 * 1024 * 1024,
  textBytes: 150 * 1024,
  totalTextBytes: 400 * 1024,
});
const attachmentTextPart = z.object({
  type: z.literal("text"), mime: z.literal("text/plain"),
  url: z.url(), maxBytes: z.number().int().positive().max(ATTACHMENT_WIRE_LIMITS.textBytes),
  truncated: z.literal(true).optional(),
});
const attachmentPart = z.discriminatedUnion("type", [
  attachmentTextPart,
  z.object({ type: z.literal("note"), text: z.string().max(300) }),
  z.object({
    type: z.literal("image"), mime: z.enum(["image/jpeg", "image/png", "image/gif", "image/webp"]),
    url: z.url(), maxBytes: z.number().int().positive().max(ATTACHMENT_WIRE_LIMITS.imageBytes),
  }),
  z.object({
    type: z.literal("document"), mime: z.literal("application/pdf"),
    url: z.url(), maxBytes: z.number().int().positive().max(ATTACHMENT_WIRE_LIMITS.binaryBytes),
    fallback: attachmentTextPart.optional(),
  }),
]);
export const claimedAttachmentsSchema = z.array(z.object({
  id: z.uuid(), name: z.string().min(1).max(255), label: z.string().max(300),
  parts: z.array(attachmentPart).min(1).max(30),
})).min(1).max(ATTACHMENT_WIRE_LIMITS.files);

export const slotSchema = z.enum(["live", "routine"]);

/**
 * POST /api/agent/relay/local body: a turn the owner had with Hydra on the Mac itself (local voice).
 * The server appends his words and the reply to threadId (when it is his), else to his newest thread
 * updated in the last 30 minutes (counted back from `at`, never from the future), else to a new one,
 * and answers {threadId}: the Mac keeps it as its current thread for 30 minutes of quiet.
 */
export const localTurnSchema = z.object({
  user: z.string().min(1).max(8000),
  assistant: z.string().max(32000),
  turnId: z.uuid().optional(),
  threadId: z.uuid().nullable().optional(),
  historyRevision: z.number().int().min(0).max(2147483647).optional(),
  at: z.iso.datetime({ offset: true }).optional(),
}).refine((b) => b.historyRevision === undefined ? b.threadId !== null : !!b.turnId);

/**
 * POST /api/agent/relay/subturn body (the server brain only; W5 contract section 7): the brain asks
 * the Mac to act inside the turn it holds under claimId. Answers 201 {subTurnId}. Only a Mac claims a
 * sub-turn: its /relay/next turn carries parentTurnId and allowedTools ["mac"]. No Mac online: it is
 * closed at once and its result says "Your Mac is offline.".
 * hard (A3): the brain's own verdict on the step, sent on every sub-turn: "money" if it pays, buys, orders, subscribes,
 * sends or transfers money or trades, "credential" if it types, pastes, reveals or reads a password, passcode, PIN,
 * one-time code, API key, secret, token, seed phrase or card number, or opens a password manager or a secret file,
 * "none" otherwise (null or missing: no verdict). The tag only adds: the instruction's words still decide too.
 * A3 hard limits (web hardMatch on the tag and the instruction): a credential step is refused, 403 {error: "refused", message};
 * a money step is made and tagged: the answer carries hard "money", and so does the sub-turn the Mac claims from
 * /relay/next, at the top level (hard: "money") and in its input ({text, hard: "money"}; 0256). The Mac must treat
 * every action of a turn with hard "money" as a money action: it always asks, Approve all or not (and the approval
 * route treats every ask in it as money too). Only a Mac whose poll declares hardTags runs such a sub-turn: an older
 * Mac leaves it queued while one that declares hardTags is online (0256 claim), else its claim closes it with
 * mac_outdated.
 */
export const relaySubturnSchema = z.object({
  turnId: z.uuid(),
  claimId: z.uuid(),
  instruction: z.string().trim().min(1).max(LIMITS.instruction),
  hard: hardTagSchema,
});

/**
 * GET /api/agent/relay/subturn?id= answer: the brain polls until status is done, error or expired and
 * uses text as the tool result (the Mac's words; on error or expiry, its words so far and the reason).
 */
export const subturnStatusSchema = z.enum(["queued", "claimed", "done", "error", "expired"]);
export const subturnResultSchema = z.object({ status: subturnStatusSchema, text: z.string() });
