import { homedir } from "node:os";
import { join } from "node:path";

export const BASE_URLS = {
  prod: "https://b2b-authproxy.taxi.yandex.net",
  test: "https://b2b.taxi.tst.yandex.net",
} as const;

/** Public test warehouse (platform station) from the same docs page. */
export const PUBLIC_TEST_STATION_ID = "fbed3aa1-2cc6-4370-ab4d-59c5cc9bb924";

export type Config = {
  token: string;
  baseUrl: string;
  readOnly: boolean;
  /** Optional: where yd_download_labels also writes PDFs. Unset means inline only. */
  downloadDir?: string;
  /** Default source station (your warehouse or drop-off point) when a tool call doesn't name one. */
  defaultStationId?: string;
};

function truthy(v: string | undefined): boolean {
  return v !== undefined && ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());
}

function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
}

/** Reads configuration from environment variables. Throws with a readable message if the token is missing. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const ydEnv = (env.YANDEX_DELIVERY_ENV ?? "prod").trim().toLowerCase();
  if (ydEnv !== "prod" && ydEnv !== "test") {
    throw new Error(`YANDEX_DELIVERY_ENV must be "prod" or "test", got "${ydEnv}"`);
  }
  const isTest = ydEnv === "test";

  const token = env.YANDEX_DELIVERY_TOKEN?.trim();
  if (!token) throw new Error("YANDEX_DELIVERY_TOKEN must be set");

  return {
    token,
    baseUrl: (env.YANDEX_DELIVERY_BASE_URL?.trim() || BASE_URLS[ydEnv]).replace(/\/+$/, ""),
    readOnly: truthy(env.YANDEX_DELIVERY_READ_ONLY),
    downloadDir: env.YANDEX_DELIVERY_DOWNLOAD_DIR?.trim() ? expandHome(env.YANDEX_DELIVERY_DOWNLOAD_DIR.trim()) : undefined,
    defaultStationId: env.YANDEX_DELIVERY_STATION_ID?.trim() || (isTest ? PUBLIC_TEST_STATION_ID : undefined),
  };
}
