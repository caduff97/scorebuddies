import type { Player, Round } from "../types";
import {
  buildCsvFileName,
  buildScoreboardCsv,
  CSV_BOM,
  downloadCsv,
} from "./csv";

const player = (id: string, name: string, rank: number, totalScore: number): Player => ({
  id,
  name,
  rank,
  totalScore,
  rounds: [],
});

const round = (roundNumber: number, scores: [string, number][]): Round => ({
  id: `r${roundNumber}`,
  roundNumber,
  scores: scores.map(([playerId, score]) => ({ playerId, score })),
});

describe("buildScoreboardCsv", () => {
  it("builds header and rows in the given order with CRLF endings", () => {
    const players = [player("a", "Ana", 1, 15), player("b", "Ben", 2, 9)];
    const rounds = [
      round(1, [["a", 10], ["b", 4]]),
      round(2, [["a", 5], ["b", 5]]),
    ];
    expect(buildScoreboardCsv(players, rounds)).toBe(
      "Rank,Player,Round 1,Round 2,Total\r\n" +
        "1,Ana,10,5,15\r\n" +
        "2,Ben,4,5,9\r\n"
    );
  });

  it("orders round columns ascending", () => {
    const players = [player("a", "Ana", 1, 3)];
    const rounds = [round(2, [["a", 2]]), round(1, [["a", 1]])];
    expect(buildScoreboardCsv(players, rounds)).toBe(
      "Rank,Player,Round 1,Round 2,Total\r\n1,Ana,1,2,3\r\n"
    );
  });

  it("uses 0 for a missing round score", () => {
    const players = [player("a", "Ana", 1, 7), player("b", "Ben", 2, 0)];
    const rounds = [round(1, [["a", 7]])];
    expect(buildScoreboardCsv(players, rounds)).toBe(
      "Rank,Player,Round 1,Total\r\n1,Ana,7,7\r\n2,Ben,0,0\r\n"
    );
  });

  it("keeps negative scores as plain numbers", () => {
    const players = [player("a", "Ana", 1, -3)];
    const rounds = [round(1, [["a", -3]])];
    expect(buildScoreboardCsv(players, rounds)).toBe(
      "Rank,Player,Round 1,Total\r\n1,Ana,-3,-3\r\n"
    );
  });

  it("quotes names with commas, quotes and line breaks", () => {
    const players = [
      player("a", "Smith, Ann", 1, 0),
      player("b", 'Bob "Bobby" Lee', 2, 0),
      player("c", "Two\nLines", 3, 0),
    ];
    expect(buildScoreboardCsv(players, [])).toBe(
      "Rank,Player,Total\r\n" +
        '1,"Smith, Ann",0\r\n' +
        '2,"Bob ""Bobby"" Lee",0\r\n' +
        '3,"Two\nLines",0\r\n'
    );
  });

  it("keeps accented names unchanged", () => {
    const players = [player("a", "José Ñandú", 1, 0)];
    expect(buildScoreboardCsv(players, [])).toBe(
      "Rank,Player,Total\r\n1,José Ñandú,0\r\n"
    );
  });

  it("prefixes formula-like names with a single quote", () => {
    const players = [
      player("a", "=SUM(A1)", 1, 0),
      player("b", "+1", 2, 0),
      player("c", "-2", 3, 0),
      player("d", "@cmd", 4, 0),
      player("e", "\tTab", 5, 0),
      player("f", "\rCR", 6, 0),
      player("g", '=HYPERLINK("x","y")', 7, 0),
      player("h", "a=b", 8, 0),
    ];
    expect(buildScoreboardCsv(players, [])).toBe(
      "Rank,Player,Total\r\n" +
        "1,'=SUM(A1),0\r\n" +
        "2,'+1,0\r\n" +
        "3,'-2,0\r\n" +
        "4,'@cmd,0\r\n" +
        "5,'\tTab,0\r\n" +
        "6,\"'\rCR\",0\r\n" +
        "7,\"'=HYPERLINK(\"\"x\"\",\"\"y\"\")\",0\r\n" +
        "8,a=b,0\r\n"
    );
  });

  it("works with no rounds", () => {
    const players = [player("a", "Ana", 1, 0)];
    expect(buildScoreboardCsv(players, [])).toBe(
      "Rank,Player,Total\r\n1,Ana,0\r\n"
    );
  });

  it("outputs only the header with no players", () => {
    expect(buildScoreboardCsv([], [round(1, [])])).toBe(
      "Rank,Player,Round 1,Total\r\n"
    );
  });
});

describe("buildCsvFileName", () => {
  // Local-time constructor: 29 Dec 2026, 23:30 local.
  const date = new Date(2026, 11, 29, 23, 30);

  it("slugifies the game name and appends the local date", () => {
    expect(buildCsvFileName("Friday Night!", date)).toBe(
      "friday-night-2026-12-29.csv"
    );
  });

  it("strips accents", () => {
    expect(buildCsvFileName("Café Noël", date)).toBe("cafe-noel-2026-12-29.csv");
  });

  it("zero-pads month and day", () => {
    expect(buildCsvFileName("x", new Date(2026, 0, 5))).toBe("x-2026-01-05.csv");
  });

  it("falls back to scorebuddies when empty or unusable", () => {
    expect(buildCsvFileName("", date)).toBe("scorebuddies-2026-12-29.csv");
    expect(buildCsvFileName("   ", date)).toBe("scorebuddies-2026-12-29.csv");
    expect(buildCsvFileName("???/\\..", date)).toBe("scorebuddies-2026-12-29.csv");
    expect(buildCsvFileName("日本語", date)).toBe("scorebuddies-2026-12-29.csv");
  });
});

describe("downloadCsv", () => {
  it("downloads a blob that starts with a UTF-8 BOM", async () => {
    let captured: Blob | undefined;
    const urlApi = URL as unknown as Record<string, unknown>;
    const originalCreate = urlApi.createObjectURL;
    const originalRevoke = urlApi.revokeObjectURL;
    urlApi.createObjectURL = (b: Blob) => {
      captured = b;
      return "blob:test";
    };
    urlApi.revokeObjectURL = jest.fn();
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      downloadCsv("Rank,Player\r\n", "x.csv");
      expect(click).toHaveBeenCalledTimes(1);
      expect(captured).toBeDefined();
      const text = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(captured as Blob);
      });
      // readAsText strips a leading BOM, so check the raw bytes instead.
      const bytes = await new Promise<Uint8Array>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(captured as Blob);
      });
      expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      expect(text).toBe("Rank,Player\r\n");
      expect(CSV_BOM).toBe("\uFEFF");
    } finally {
      click.mockRestore();
      urlApi.createObjectURL = originalCreate;
      urlApi.revokeObjectURL = originalRevoke;
    }
  });
});
