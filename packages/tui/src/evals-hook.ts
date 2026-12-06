export type TuiEvalsModule = {
  buildOfflineParityReleaseGate: () => {
    status: "pass" | "fail";
    profile: string;
    compared_to: string;
    summary: string;
    next_task?: string;
    dimensions: Array<{ id: string; status: string; score: number; next_task?: string }>;
    red_lines: Array<{ id: string; status: string; next_task?: string }>;
    near_claude_code: string[];
    gaps: string[];
  };
  runCacheLabReport: () => string[];
  runLocalEvals: (root?: string) => Array<{ name: string; status: "pass" | "fail"; message: string }>;
  runTuiReplayReport: () => string[];
};

let evalsLoader: (() => Promise<TuiEvalsModule>) | undefined;

export function registerTuiEvalsLoader(loader: () => Promise<TuiEvalsModule>): void {
  evalsLoader = loader;
}

export async function loadTuiEvalsModule(): Promise<TuiEvalsModule> {
  if (!evalsLoader) {
    throw new Error("Local evals runner is not registered in this entrypoint.");
  }
  return evalsLoader();
}
