// CSV export for the scoreboard.
import type { Player, Round } from "../types";

export const CSV_BOM = "\uFEFF";
const EOL = "\r\n";
const DEFAULT_FILE_BASE = "scorebuddies";

// Characters that make spreadsheets treat a cell as a formula.
const FORMULA_START = /^[=+\-@\t\r]/;

function quoteField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

// Free-text cell (player names): neutralise formulas, then quote.
function textField(value: string): string {
  return quoteField(FORMULA_START.test(value) ? `'${value}` : value);
}

// Same rule as getPlayerScoreForRound in ScoreBoard.tsx: missing score is 0.
function scoreForRound(
  rounds: Round[],
  playerId: string,
  roundNumber: number
): number {
  const round = rounds.find((r) => r.roundNumber === roundNumber);
  if (!round) return 0;
  const entry = round.scores.find((s) => s.playerId === playerId);
  return entry ? entry.score : 0;
}

// Builds CSV text (no BOM; downloadCsv adds it). `players` must already be in
// ranking order.
export function buildScoreboardCsv(players: Player[], rounds: Round[]): string {
  const roundNumbers = Array.from(
    new Set(rounds.map((r) => r.roundNumber))
  ).sort((a, b) => a - b);

  const header = [
    "Rank",
    "Player",
    ...roundNumbers.map((n) => `Round ${n}`),
    "Total",
  ];

  const rows = players.map((player) => [
    String(player.rank),
    textField(player.name),
    ...roundNumbers.map((n) => String(scoreForRound(rounds, player.id, n))),
    String(player.totalScore),
  ]);

  return [header, ...rows].map((row) => row.join(",")).join(EOL) + EOL;
}

const pad = (n: number) => String(n).padStart(2, "0");

// e.g. "friday-night-2026-12-29.csv", using the local date.
export function buildCsvFileName(gameName: string, date: Date = new Date()): string {
  const slug = (gameName || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/g, "");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}`;
  return `${slug || DEFAULT_FILE_BASE}-${day}.csv`;
}

// Triggers a browser download of the CSV, starting with a UTF-8 BOM for Excel.
export function downloadCsv(csv: string, fileName: string): void {
  const blob = new Blob([CSV_BOM, csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
