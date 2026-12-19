import wordData from './generated/word-data.json';
import { createSolverData, filterTier, getAdvice, parseRows } from './lib/solver.ts';
import type { Advice, Mode, Row, SolverData, TierId } from './lib/solver.ts';

export interface WorkerRequest {
  id: number;
  rows: Row[];
  tier: TierId;
  mode: Mode;
}

export interface WorkerResponse {
  id: number;
  advice: Advice;
  candidates: string[];
}

let data: SolverData | null = null;

function getData(): SolverData {
  if (!data) {
    data = createSolverData({
      allowedGuesses: wordData.allowedGuesses,
      curated: wordData.curated,
      olson: wordData.olson,
      all: wordData.allowedGuesses,
    });
  }
  return data;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const { id, rows, tier, mode } = event.data;
  const solverData = getData();
  const advice = getAdvice(solverData, rows, tier, mode, { limit: 4 });
  const parsed = parseRows(solverData, rows);
  const candidates = filterTier(solverData, tier, parsed).map((index) => solverData.words[index]);
  const response: WorkerResponse = { id, advice, candidates };
  scope.postMessage(response);
});
