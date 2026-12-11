import { describe, expect, it, vi } from "vitest";
import { importPdfPreview, sameTownSpelling, splitTourRemarkParts } from "../src/services/pdf-order-import.js";

type Row = { company: string; address: string; city: string; type?: "LOAD" | "UNLOAD"; date?: string; instructions?: string };
const row = (item: Row, index: number) => ({ sequence: index + 1, type: item.type ?? "UNLOAD", company: item.company, address: item.address, city: item.city,
  appointmentLocal: null, ...(item.date ? { appointmentDateLocal: item.date } : {}), ...(item.instructions ? { instructions: item.instructions } : {}),
  referenceNumbers: [], sourcePage: 1, confidence: 0.9 });

async function read(tourRemarks: string, rows: Row[]) {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ output_text: JSON.stringify({
    drafts: [{
      orderNumber: "71123858", vehicleNumber: null, vehiclePlate: "B-CY7446", trailerPlate: "GÖ-FX283",
      departmentCompany: "Schnellecke Transportlogistik GmbH", departmentAddress: "Rudolf-Diesel-Straße 2, 14974 Ludwigsfelde", departmentCity: "Ludwigsfelde", departmentSourcePage: 1,
      tourRemarks, tourRemarksSourcePage: 1, stops: rows.map(row), warnings: []
    }], warnings: []
  }) }), { status: 200 })) as unknown as typeof fetch;
  return (await importPdfPreview(Buffer.from("%PDF-1.7"), "auftrag.pdf", { apiKey: "test-key", fetchImpl })).drafts[0]!;
}

// Tour 20569958 (02.12.2026): «Avis» introduces delivery notice numbers; München was read as the town «Avis».
describe("«Avis» numbers after a place", () => {
  const MUENCHEN = { company: "MAN Truck & Bus AG", address: "Dachauer Straße 667, D 80995 München", city: "München", type: "LOAD" as const };
  const DACHAU = { company: "MAN Truck & Bus AG", address: "Max-Planck-Straße 1, D 85221 Dachau", city: "Dachau", type: "LOAD" as const };
  const LINAMAR = { company: "Linamar Casting Solutions Leipzig GmbH", address: "Georg-Fischer-Str. 2, D 04249 Leipzig", city: "Leipzig" };

  it("«_MAN München Avis 643374+64593+MAN Dachau Avis 64490+64625 für divers»: two MAN plants with their numbers, then the Abteilung", async () => {
    const draft = await read("_MAN München Avis 643374+64593+MAN Dachau Avis 64490+64625 für divers", [DACHAU, MUENCHEN, LINAMAR]);
    expect(draft.stops.map((stop) => [stop.type, stop.address, stop.city])).toEqual([
      ["LOAD", "Dachauer Straße 667, D 80995 München", "München"],
      ["LOAD", "Max-Planck-Straße 1, D 85221 Dachau", "Dachau"],
      ["UNLOAD", "Rudolf-Diesel-Straße 2, 14974 Ludwigsfelde", "Ludwigsfelde"]
    ]);
    expect(draft.stops[0]!.referenceNumbers).toEqual(expect.arrayContaining(["643374", "64593"]));
    expect(draft.stops[1]!.referenceNumbers).toEqual(expect.arrayContaining(["64490", "64625"]));
    expect(draft.stops.some((stop) => stop.city === "Avis")).toBe(false);
  });

  it("a number alone after «+» belongs to the place before it", () => {
    expect(splitTourRemarkParts("_MAN München Avis 643374+64593+MAN Dachau Avis-Nr. 64490+64625")).toEqual([
      { label: "_MAN München", references: ["643374", "64593"], cargo: null },
      { label: "MAN Dachau", references: ["64490", "64625"], cargo: null }
    ]);
  });

  it("a bracket with digits is the gate, words after a dash are a note", () => {
    expect(splitTourRemarkParts("VW Hannover (H02/U4) - anladen")).toEqual([{ label: "VW Hannover", references: ["H02/U4"], cargo: null, note: "anladen" }]);
  });
});

// Owner, 03.12.2026: «если в описании тура написан город и рядом цифры, адрес должен искаться в самом Auftrag».
describe("digits written next to a town are never the town", () => {
  const TALKE = { company: "ALFRED TALKE GmbH & Co. KG", address: "Justus-von-Liebig-Str. 23, D 01987 Schwarzheide", city: "Schwarzheide", type: "LOAD" as const };
  const PROSEAT = { company: "Proseat GmbH + Co. KG", address: "In der Tütenbecke 27, D 32339 Espelkamp", city: "Espelkamp" };
  const ZENDA = { company: "Zenda Dienstleistungen GmbH", address: "Am Kraftwerk 23, D 34582 Borken", city: "Borken" };
  // What the model returned on 03.12: the words of the Tourbemerkung as a stop.
  const UHR = { company: "Espelkamp 04.12. 8-11", address: "Uhr", city: "Uhr" };

  it("tour 20570118 «Proseat Sshwarzheide für Espelkamp 04.12. 8-11 Uhr»: the rows of both towns, the window from the remark", async () => {
    const draft = await read("Proseat Sshwarzheide für Espelkamp 04.12. 8-11 Uhr", [TALKE, PROSEAT, UHR]);
    expect(draft.stops.map((stop) => [stop.type, stop.company, stop.address, stop.city])).toEqual([
      ["LOAD", "ALFRED TALKE GmbH & Co. KG", "Justus-von-Liebig-Str. 23, D 01987 Schwarzheide", "Schwarzheide"],
      ["UNLOAD", "Proseat GmbH + Co. KG", "In der Tütenbecke 27, D 32339 Espelkamp", "Espelkamp"]
    ]);
    expect(draft.stops[1]).toMatchObject({ appointmentWindowStartLocal: expect.stringMatching(/^\d{4}-12-04T08:00$/), appointmentWindowEndLocal: expect.stringMatching(/^\d{4}-12-04T11:00$/) });
    expect(JSON.stringify(draft.stops)).not.toContain("Uhr");
  });

  it("tour 20570040 «… für Borken D81»: the row in Borken, D81 is its Abladestelle", async () => {
    const draft = await read("Hydro Crimmitschau für Borken D81", [{ company: "Hydro", address: "Robert-Koch-Str. 4, D 08451 Crimmitschau", city: "Crimmitschau", type: "LOAD" }, ZENDA]);
    expect(draft.stops[1]).toMatchObject({ type: "UNLOAD", company: "Zenda Dienstleistungen GmbH", address: "Am Kraftwerk 23, D 34582 Borken", city: "Borken" });
    expect(draft.stops[1]!.referenceNumbers).toContain("D81");
    expect(draft.warnings.map((warning) => warning.code)).not.toContain("TABLE_STOPS_NOT_IN_TOUR_REMARKS");
  });

  it("takes codes, days and hours out of the place", () => {
    expect(splitTourRemarkParts("Borken D81")).toEqual([{ label: "Borken", references: ["D81"], cargo: null }]);
    expect(splitTourRemarkParts("Espelkamp 04.12. 8-11 Uhr")).toEqual([{ label: "Espelkamp", references: [], cargo: null, schedule: { day: 4, month: 12, from: "08:00", to: "11:00" } }]);
    expect(splitTourRemarkParts("VW Wolfsburg am 05.12.26 um 13:30 Uhr")).toEqual([{ label: "VW Wolfsburg", references: [], cargo: null, schedule: { day: 5, month: 12, year: 2026, from: "13:30" } }]);
    // Still places: a town after its postcode digits, a company «am» a river, a number that is no day.
    expect(splitTourRemarkParts("87 Wolfertschwenden")).toEqual([{ label: "Wolfertschwenden", references: [], cargo: null, postalPrefix: "87" }]);
    expect(splitTourRemarkParts("Frankfurt am Main")).toEqual([{ label: "Frankfurt am Main", references: [], cargo: null }]);
    expect(splitTourRemarkParts("MB Sindelfingen 131 LG")).toEqual([{ label: "MB Sindelfingen", references: ["131"], cargo: "Leergut" }]);
  });
});

// Owner, 11.12.2026: «palettentausch означает замена палет, если стоит время, его нужно вписывать как термин, а не как место».
describe("times and notes between «//» are never a place", () => {
  const LINAMAR = { company: "Linamar Casting Solutions Leipzig GmbH", address: "Georg-Fischer-Str. 2, D 04249 Leipzig", city: "Leipzig", type: "LOAD" as const, date: "2026-12-11" };
  const MAN = { company: "MAN Truck & Bus AG", address: "Dachauer Straße 667, D 80995 München", city: "München", date: "2026-12-14" };
  const DM = { company: "dm-drogerie markt GmbH + Co. KG", address: "Hafenstraße 1, D 14641 Wustermark", city: "Wustermark", type: "LOAD" as const, date: "2026-12-11" };
  const SCHULZE = { company: "Schulze Logistik Berlin GmbH", address: "Duisburger Strasse 1 - 3, D 14641 Wustermark", city: "Wustermark", date: "2026-12-14" };

  it("tour 20571026 «bis 15 Uhr //Linamar Leipzig für MAN München // 7-14 Uhr/ …»: the times are the Termin of the loading and the unloading", async () => {
    const draft = await read("bis 15 Uhr //Linamar Leipzig für MAN München // 7-14 Uhr/ nst/ Sendung- Nr. 449604/ 13,6 ldm//Plane//kein Tausch //", [LINAMAR, MAN]);
    expect(draft.stops.map((stop) => [stop.type, stop.company, stop.address])).toEqual([
      ["LOAD", "Linamar Casting Solutions Leipzig GmbH", "Georg-Fischer-Str. 2, D 04249 Leipzig"],
      ["UNLOAD", "MAN Truck & Bus AG", "Dachauer Straße 667, D 80995 München"]
    ]);
    expect(draft.stops[0]).toMatchObject({ appointmentWindowStartLocal: "2026-12-11T06:00", appointmentWindowEndLocal: "2026-12-11T15:00" });
    expect(draft.stops[1]).toMatchObject({ appointmentWindowStartLocal: "2026-12-14T07:00", appointmentWindowEndLocal: "2026-12-14T14:00" });
    expect(draft.stops[1]!.instructions).toContain("kein Tausch (без обмена паллет)");
    const fields = draft.stops.flatMap((stop) => [stop.company, stop.address, stop.city]);
    expect(fields).not.toContain("bis");
    expect(fields).not.toContain("ldm");
  });

  it("tour 20571349 «Heilbronn für Wustermark mit Palettentausch»: the unloading is in Wustermark, the pallet exchange is its note", async () => {
    const draft = await read("Heilbronn für Wustermark mit Palettentausch", [DM, SCHULZE]);
    const unload = draft.stops.find((stop) => stop.type === "UNLOAD")!;
    expect(unload).toMatchObject({ city: "Wustermark", address: expect.stringContaining("14641 Wustermark") });
    expect(unload.instructions).toContain("mit Palettentausch (обмен паллет)");
    expect(JSON.stringify(draft.stops.map((stop) => [stop.company, stop.address, stop.city]))).not.toContain("Palettentausch");
    expect(draft.stops[0]).toMatchObject({ type: "LOAD", city: "Heilbronn" });
  });

  it("reads the parts of the Tourbemerkung", () => {
    expect(splitTourRemarkParts("Wustermark mit Palettentausch")).toEqual([{ label: "Wustermark", references: [], cargo: null, note: "mit Palettentausch (обмен паллет)" }]);
    expect(splitTourRemarkParts("MAN München bis 15 Uhr")).toEqual([{ label: "MAN München", references: [], cargo: null, schedule: { to: "15:00" } }]);
    // «13,6 ldm»: a comma between digits is a decimal, never two stops.
    expect(splitTourRemarkParts("Leipzig, 13,6 ldm").map((part) => part.label)).toEqual(["Leipzig", "13,6 ldm"]);
  });
});

// Owner, 11.12.2026, tour 20571464: «откуда-то взялся Zwickau» — CO51101 is the Sendungsnummer «CO51101-0040418203», not a trailer.
describe("a code after the place is its Sendungsnummer, never a trailer swap", () => {
  it("«Rud. GM CO51101 für LKY Neukirchen»: load at Rudolph in Großmehring, no trailer yard", async () => {
    const draft = await read("Rud. GM CO51101 für LKY Neukirchen", [
      { company: "Rudolph General Solutions GmbH", address: "Gutenbergstr. 5, D 85098 Großmehring", city: "Großmehring", type: "LOAD" },
      { company: "LKY Wartungs- und Industrie-Service GmbH", address: "Adorfer Hauptstraße 16, D 09221 Neukirchen/Erzgebirge", city: "Neukirchen/Erzgebirge" }
    ]);
    expect(draft.stops.map((stop) => [stop.type, stop.company, stop.address])).toEqual([
      ["LOAD", "Rudolph General Solutions GmbH", "Gutenbergstr. 5, D 85098 Großmehring"],
      ["UNLOAD", "LKY Wartungs- und Industrie-Service GmbH", "Adorfer Hauptstraße 16, D 09221 Neukirchen/Erzgebirge"]
    ]);
    expect(JSON.stringify(draft)).not.toContain("Trailer Yard");
    expect(JSON.stringify(draft)).not.toContain("Zwickau");
    expect(splitTourRemarkParts("Rud. GM CO51101")).toEqual([{ label: "Rud. GM", references: ["CO51101"], cargo: null }]);
  });
});

const DAIMLER = { company: "Daimler Buses GmbH", address: "Otto-Renner-Str. 40, D 89231 Neu-Ulm", city: "Neu-Ulm" };
const PESTER = { company: "Pester Pac", address: "Haupstrasse 50, D 87787 Wolfertschwenden", city: "Wolfertschwenden" };
const codes = (draft: { warnings: Array<{ code: string }> }) => draft.warnings.map((warning) => warning.code);

describe("a Tourbemerkung stop finds its row in the Auftrag table (tour 71123858, 11.11.2026)", () => {
  it("'87 Wolfertschwerden' is the row in 87787 Wolfertschwenden: digits are the postcode area, the town is misspelt", async () => {
    const draft = await read("vorladen Lager --> Daimler Neu-Ulm + 87 Wolfertschwerden", [DAIMLER, PESTER]);
    expect(draft.stops.map((stop) => [stop.type, stop.company, stop.address])).toEqual([
      ["LOAD", "Schnellecke Transportlogistik GmbH", "Rudolf-Diesel-Straße 2, 14974 Ludwigsfelde"],
      ["UNLOAD", "Daimler Buses GmbH", "Otto-Renner-Str. 40, D 89231 Neu-Ulm"],
      ["UNLOAD", "Pester Pac", "Haupstrasse 50, D 87787 Wolfertschwenden"]
    ]);
    expect(draft.warnings.find((warning) => warning.code === "TOUR_REMARKS_CITY_SPELLING")?.message)
      .toBe("В Tourbemerkung «Wolfertschwerden» — это Wolfertschwenden: так напечатан адрес в Auftrag.");
    expect(codes(draft)).not.toContain("TOUR_REMARKS_STOP_NOT_FOUND");
    expect(draft.stops.some((stop) => stop.company === "87")).toBe(false);
  });

  it("the row is found when the model keeps the postcode in the city field", async () => {
    const draft = await read("vorladen Lager --> 87 Wolfertschwerden", [{ ...PESTER, city: "D 87787 Wolfertschwenden" }]);
    expect(draft.stops[1]).toMatchObject({ company: "Pester Pac", address: "Haupstrasse 50, D 87787 Wolfertschwenden" });
  });

  it("the digits must be the start of the row's postcode", async () => {
    const draft = await read("vorladen Lager --> 87 Wolfertschwerden", [{ ...PESTER, address: "Haupstrasse 50, D 12345 Wolfertschwenden" }]);
    expect(draft.stops[1]).toMatchObject({ company: null, address: "Wolfertschwerden", city: "Wolfertschwerden", provenance: "PLACEHOLDER" });
    expect(draft.warnings.find((warning) => warning.code === "TOUR_REMARKS_STOP_NOT_FOUND")?.message).toContain("индекс начинается на 87");
  });

  it("a misspelling is not forgiven while a row prints the town as written", async () => {
    const draft = await read("vorladen Lager --> Wolfertschwerden", [PESTER, { company: "Muster GmbH", address: "Dorfstr. 1, 99999 Wolfertschwerden", city: "Wolfertschwerden" }]);
    expect(draft.stops[1]).toMatchObject({ company: "Muster GmbH" });
    expect(codes(draft)).not.toContain("TOUR_REMARKS_CITY_SPELLING");
  });

  it("no row in the table: the stop is placed by the town of the Tourbemerkung, without a made-up company", async () => {
    const draft = await read("vorladen Lager --> Daimler Neu-Ulm + 87 Wolfertschwerden", [DAIMLER]);
    expect(draft.stops[2]).toMatchObject({ company: null, address: "Wolfertschwerden", city: "Wolfertschwerden", provenance: "PLACEHOLDER" });
  });
});

describe("the only row of a town is the place, whatever the company is called", () => {
  const evobus = { company: "EvoBus GmbH", address: "Otto-Renner-Str. 40, 89231 Neu-Ulm", city: "Neu-Ulm" };

  it("'Daimler Neu-Ulm' takes the single Neu-Ulm row and the dispatcher is asked to check the company", async () => {
    const draft = await read("vorladen Lager --> Daimler Neu-Ulm", [evobus]);
    expect(draft.stops[1]).toMatchObject({ company: "EvoBus GmbH", address: "Otto-Renner-Str. 40, 89231 Neu-Ulm", provenance: "TOUR_REMARKS" });
    expect(draft.stops[1]!.confidence).toBeLessThanOrEqual(0.6);
    expect(draft.warnings.find((warning) => warning.code === "TOUR_REMARKS_COMPANY_DIFFERS")?.message)
      .toBe("В Tourbemerkung «Daimler Neu-Ulm», в таблице в Neu-Ulm одна строка — «EvoBus GmbH». Взят её адрес; проверьте фирму.");
  });

  it("two rows in the town and neither names the company: no guess", async () => {
    const draft = await read("vorladen Lager --> Daimler Neu-Ulm", [evobus, { company: "Muster Logistik", address: "Industriestr. 3, 89231 Neu-Ulm", city: "Neu-Ulm" }]);
    expect(draft.stops[1]).toMatchObject({ provenance: "PLACEHOLDER", company: "Daimler" });
    expect(codes(draft)).not.toContain("TOUR_REMARKS_COMPANY_DIFFERS");
  });

  it("'Seifert & BLG Bremen': the BLG row stays with BLG, Seifert does not take it", async () => {
    const draft = await read("vorladen Lager --> Seifert & BLG Bremen", [{ company: "BLG Industrielogistik GmbH & Co. KG", address: "Senator-Mester-Straße 17, 28197 Bremen", city: "Bremen" }]);
    expect(draft.stops.slice(1).map((stop) => [stop.company, stop.provenance])).toEqual([
      ["Seifert", "PLACEHOLDER"], ["BLG Industrielogistik GmbH & Co. KG", "TOUR_REMARKS"]
    ]);
    expect(codes(draft)).not.toContain("TOUR_REMARKS_COMPANY_DIFFERS");
  });
});

describe("parts of a Tourbemerkung", () => {
  it("digits before a town are the postcode area; codes after a place stay references", () => {
    expect(splitTourRemarkParts("Daimler Neu-Ulm + 87 Wolfertschwerden")).toEqual([
      { label: "Daimler Neu-Ulm", references: [], cargo: null },
      { label: "Wolfertschwerden", references: [], cargo: null, postalPrefix: "87" }
    ]);
    expect(splitTourRemarkParts("38239 Salzgitter")[0]).toMatchObject({ label: "Salzgitter", postalPrefix: "38239" });
    expect(splitTourRemarkParts("MB Düsseldorf 477339 070A")).toEqual([{ label: "MB Düsseldorf", references: ["477339", "070A"], cargo: null }]);
    expect(splitTourRemarkParts("477339 MB Düsseldorf")[0]).toMatchObject({ label: "MB Düsseldorf", references: ["477339"] });
  });

  it("a typo is one or two letters in a long name, never in a short one", () => {
    expect(sameTownSpelling("Wolfertschwerden", "Wolfertschwenden")).toBe(true);
    expect(sameTownSpelling("Salzgiter", "Salzgitter")).toBe(true);
    expect(sameTownSpelling("Kassel", "Kasel")).toBe(true);
    expect(sameTownSpelling("Hof", "Hot")).toBe(false);
    expect(sameTownSpelling("Ulm", "Ulm")).toBe(true);
    expect(sameTownSpelling("Halle", "Kalle")).toBe(false);
    expect(sameTownSpelling("Neustadt", "Neuburg")).toBe(false);
    expect(sameTownSpelling("Bremen", "Bremerhaven")).toBe(false);
  });
});
