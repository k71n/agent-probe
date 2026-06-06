/**
 * Single source of truth for every cross-module constant.
 * Grep here before defining a constant anywhere else.
 */

/** The published package name (finalized 2026-06-06). */
export const TOOL_NAME = "agent-probe";

/**
 * Probe Marker token (value finalized with the package name, 2026-06-06).
 * Markers are own-line comment pairs:
 *   // <MARKER_TOKEN>-begin <probe-id>
 *   // <MARKER_TOKEN>-end <probe-id>
 */
export const MARKER_TOKEN = "agent-probe";

/**
 * The playbook resource URI. Advertised in the start_session
 * response and registered in server.ts — single-sourced here.
 */
export const PLAYBOOK_URI = "playbook://probes";

/** Stamped into each session DB via PRAGMA user_version for safe orphan inspection. */
export const SCHEMA_VERSION = 1;

/**
 * Closed error-code enum. Every tool error is { code, message, hint } with
 * `code` drawn from here — never inline strings.
 */
export const ERROR_CODES = {
  NO_ACTIVE_SESSION: "NO_ACTIVE_SESSION",
  STALE_SESSION_EXISTS: "STALE_SESSION_EXISTS",
  MARKERS_REMAIN: "MARKERS_REMAIN",
  RUN_NOT_FOUND: "RUN_NOT_FOUND",
  INSTANCE_CONFLICT: "INSTANCE_CONFLICT",
  /** One active session at a time (v1). */
  SESSION_ALREADY_ACTIVE: "SESSION_ALREADY_ACTIVE",
  /** Illegal session state-machine transition. */
  INVALID_STATE: "INVALID_STATE",
  /** No run is currently open. */
  NO_ACTIVE_RUN: "NO_ACTIVE_RUN",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Resource caps. Featherweight is enforced, not asserted. */
export const LIMITS = {
  /** Oversized payloads are truncated (event kept, warning emitted). */
  MAX_PAYLOAD_BYTES: 65536,
  /** Further events past the cap are dropped with warning. */
  MAX_EVENTS_PER_SESSION: 100_000,
  /**
   * Hard cap on events per query result (a context window holds
   * hypotheses, not haystacks). Tool `limit` inputs clamp to this.
   */
  MAX_QUERY_EVENTS: 500,
} as const;

/**
 * Elicitation wait for run confirmation. Generous by design:
 * the user is busy clicking through a reproduction. The SDK default (60s)
 * is far too short. On timeout the run stays open and end_run closes it.
 */
export const ELICIT_TIMEOUT_MS = 600_000;
