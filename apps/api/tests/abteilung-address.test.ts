import { describe, expect, it, vi } from "vitest";
import { importPdfPreview, isForeignToDepartment } from "../src/services/pdf-order-import.js";

const clarios = { sequence: 2, type: "LOAD", company: "Clarios Zwickau GmbH & Co. KG", address: "Reichenbacher Straße 89, 08056 Zwickau", city: "Zwickau", appointmentLocal: null, sourcePage: 1, confidence: 0.9 };
const sese = { sequence: 3, type: "UNLOAD", company: "SESE Heilbronn SEAT Recambios (49)", address: "Dieselstraße 12, 74076 Heilbronn", city: "Heilbronn", appointmentLocal: null, sourcePage: 1, confidence: 0.9 };

async function read(department: Record<string, unknown>, extraStops: unknown[] = []) {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ output_text: JSON.stringify({
    drafts: [{
      orderNumber: "20566480", vehicleNumber: null, vehiclePlate: null, trailerPlate: null,
      departmentCompany: "Schnellecke Transportlogistik GmbH", departmentCity: "Zwickau", departmentSourcePage: 1, ...department,
      tourRemarks: "vorladen/Lager + Clarios Zwickau für SESE Heilbronn", tourRemarksSourcePage: 1,
      stops: [...extraStops, clarios, sese], warnings: []
    }], warnings: []
  }) }), { status: 200 })) as unknown as typeof fetch;
  const result = await importPdfPreview(Buffer.from("%PDF-1.7"), "auftrag.pdf", { apiKey: "test-key", fetchImpl });
  return { draft: result.drafts[0]!, fetchImpl };
}

// Owner, 02.12.2026: letters before digits («M1492») are a trailer number; with «TY» or «vorladen» the driver swaps the
// trailer at the trailer yard. Tour 20569635: «M1492 für VW Hannover (H02/U4) - anladen».
async function readTour(tourRemarks: string, stops: unknown[], extra: Record<string, unknown> = {}) {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ output_text: JSON.stringify({
    drafts: [{
      orderNumber: "20569635", vehicleNumber: "GÖ-FX720", vehiclePlate: "GÖ-FX720", trailerPlate: "BS-S1492",
      departmentCompany: "Schnellecke Transportlogistik GmbH", departmentAddress: "Büttenstraße 4, D 08058 Zwickau", departmentCity: "Zwickau", departmentSourcePage: 1,
      tourRemarks, tourRemarksSourcePage: 1, stops, warnings: [], ...extra
    }], warnings: []
  }) }), { status: 200 })) as unknown as typeof fetch;
  return (await importPdfPreview(Buffer.from("%PDF-1.7"), "auftrag.pdf", { apiKey: "test-key", fetchImpl })).drafts[0]!;
}
const yard = { sequence: 1, type: "LOAD", company: "Traileryard Zwickau", address: "Büttenstraße 4, D 08058 Zwickau", city: "Zwickau", appointmentLocal: null, referenceNumbers: [], sourcePage: 1, confidence: 0.9 };
const vw = { sequence: 2, type: "UNLOAD", company: "Volkswagen AG", address: "Mecklenheidestr. 74, D 30419 Hannover", city: "Hannover", appointmentLocal: null, referenceNumbers: [], sourcePage: 1, confidence: 0.9 };
const trailerAsPlace = { sequence: 1, type: "LOAD", company: "M1492", address: "M1492", city: "M1492", appointmentLocal: null, referenceNumbers: [], sourcePage: 1, confidence: 0.4 };

describe("a trailer swap at the trailer yard (tour 20569635, 02.12.2026)", () => {
  it("«M1492 für VW Hannover (H02/U4) - anladen»: load at the Traileryard row, unload at Volkswagen in Hannover", async () => {
    const draft = await readTour("M1492 für VW Hannover (H02/U4) - anladen", [trailerAsPlace, yard, vw]);
    expect(draft.stops).toHaveLength(2);
    expect(draft.stops[0]).toMatchObject({ type: "LOAD", company: "Traileryard Zwickau", address: "Büttenstraße 4, D 08058 Zwickau", city: "Zwickau" });
    expect(draft.stops[0]!.instructions).toContain("Смена прицепа в Trailer Yard: взять M1492");
    expect(draft.stops[1]).toMatchObject({ type: "UNLOAD", company: "Volkswagen AG", address: "Mecklenheidestr. 74, D 30419 Hannover", city: "Hannover" });
    expect(draft.stops[1]!.referenceNumbers).toContain("H02/U4");
    expect(draft.stops[1]!.instructions).toContain("anladen");
    expect(draft.stops.map((stop) => [stop.company, stop.address, stop.city].join(" "))).not.toContain("M1492 M1492 M1492");
    const codes = draft.warnings.map((warning) => warning.code);
    expect(codes).toContain("TRAILER_SWAP");
    // «BS-S1492» is the plate of trailer M1492.
    expect(codes).not.toContain("TRAILER_DIFFERS");
    expect(codes).not.toContain("TOUR_REMARKS_STOP_NOT_FOUND");
  });

  it("a trailer number that is not the one in the header is shown to the dispatcher", async () => {
    const draft = await readTour("M1500 für VW Hannover", [yard, vw]);
    expect(draft.warnings.find((warning) => warning.code === "TRAILER_DIFFERS")?.message).toBe("В Tourbemerkung прицеп M1500, в шапке Auftrag — BS-S1492. Проверьте, какой прицеп взять.");
  });

  it("«TY» and «vorladen» without a Traileryard row take the Abteilung's address", async () => {
    for (const written of ["TY für VW Hannover", "vorladen für VW Hannover", "AB3222 für VW Hannover"]) {
      const draft = await readTour(written, [vw]);
      expect(draft.stops[0]).toMatchObject({ type: "LOAD", company: "Schnellecke Transportlogistik GmbH", address: "Büttenstraße 4, D 08058 Zwickau", city: "Zwickau" });
      expect(draft.stops[0]!.instructions).toContain("Смена прицепа в Trailer Yard");
      expect(draft.stops[1]).toMatchObject({ company: "Volkswagen AG", city: "Hannover" });
    }
  });

  it("tour 20570040 «vorladen//Lager für Borken D81»: the yard without its name in the street, then the row in Borken", async () => {
    const yardRow = { ...yard, company: "Schnellecke Transportlogistik GmbH", address: "Traileryard Zwickau Büttenstraße 4 D, 08058 Zwickau" };
    const zenda = { sequence: 2, type: "UNLOAD", company: "Zenda Dienstleistungen GmbH", address: "Am Kraftwerk 23, D 34582 Borken", city: "Borken", appointmentLocal: null, referenceNumbers: [], sourcePage: 1, confidence: 0.9 };
    const code = { sequence: 3, type: "UNLOAD", company: "D81", address: "D81", city: "Borken", appointmentLocal: null, referenceNumbers: [], sourcePage: 1, confidence: 0.4 };
    const draft = await readTour("vorladen//Lager für Borken D81", [yardRow, zenda, code], { trailerPlate: "TRAILER-STZ" });
    expect(draft.stops).toHaveLength(2);
    expect(draft.stops[0]).toMatchObject({ type: "LOAD", address: "Büttenstraße 4, 08058 Zwickau", city: "Zwickau" });
    expect(draft.stops[0]!.instructions).toContain("Смена прицепа в Trailer Yard");
    expect(draft.stops[1]).toMatchObject({ type: "UNLOAD", company: "Zenda Dienstleistungen GmbH", address: "Am Kraftwerk 23, D 34582 Borken", city: "Borken" });
    expect(draft.stops[1]!.referenceNumbers).toContain("D81");
  });

  it("the Abteilung's address loses the company written before the street", async () => {
    const draft = await readTour("TY für VW Hannover", [vw], { departmentAddress: "Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau" });
    expect(draft.stops[0]).toMatchObject({ company: "Schnellecke Transportlogistik GmbH", address: "Büttenstraße 4 D 08058 Zwickau" });
  });
});

describe("Abteilung warehouse address (tour 20566480, 10.11.2026)", () => {
  it("the fleet's own yard is never the warehouse: Mühlenweg 78 under Abteilung Zwickau is dropped", async () => {
    const { draft } = await read({ departmentAddress: "Mühlenweg 78" });
    expect(draft.stops[0]).toMatchObject({ type: "LOAD", company: "Schnellecke Transportlogistik GmbH", address: "Zwickau", city: "Zwickau" });
    expect(draft.warnings.find((warning) => warning.code === "DEPARTMENT_ADDRESS_NOT_FOUND")?.message)
      .toBe("У Abteilung Zwickau в Auftrag нет своей улицы — напечатан адрес перевозчика, он не использован. Склад ищется как «Schnellecke Transportlogistik GmbH» в Zwickau; проверьте загрузку.");
    expect(draft.stops.map((stop) => stop.city)).toEqual(["Zwickau", "Zwickau", "Heilbronn"]);
  });

  it("the carrier address named by the model, and a row for 'Lager' that carries it, are dropped too", async () => {
    const lager = { sequence: 1, type: "LOAD", company: "Lager", address: "Hauptstr. 5, 99999 Anderswo", city: "Zwickau", appointmentLocal: null, sourcePage: 1, confidence: 0.6 };
    const { draft } = await read({ departmentAddress: "Hauptstraße 5", carrierAddress: "Spedition Beispiel, Hauptstraße 5, 99999 Anderswo" }, [lager]);
    expect(draft.stops[0]).toMatchObject({ address: "Zwickau", city: "Zwickau", company: "Schnellecke Transportlogistik GmbH" });
  });

  it("an address printed with another town is not the warehouse of this Abteilung", async () => {
    const { draft } = await read({ departmentAddress: "Industrieweg 9, D 38112 Braunschweig" });
    expect(draft.stops[0]).toMatchObject({ address: "Zwickau", city: "Zwickau" });
    expect(draft.warnings.some((warning) => warning.code === "DEPARTMENT_ADDRESS_NOT_FOUND")).toBe(true);
  });

  it("no street under Abteilung: the company is looked up in its town and the dispatcher is told", async () => {
    const { draft } = await read({ departmentAddress: null });
    expect(draft.stops[0]).toMatchObject({ address: "Zwickau", city: "Zwickau", provenance: "DEPARTMENT" });
    expect(draft.warnings.find((warning) => warning.code === "DEPARTMENT_ADDRESS_NOT_FOUND")?.message)
      .toBe("У Abteilung Zwickau в Auftrag нет улицы. Склад ищется как «Schnellecke Transportlogistik GmbH» в Zwickau; проверьте загрузку.");
  });

  it("the warehouse's own address stays as printed", async () => {
    const { draft, fetchImpl } = await read({ departmentAddress: "Büttenstraße 4, 08058 Zwickau" });
    expect(draft.stops[0]).toMatchObject({ address: "Büttenstraße 4, 08058 Zwickau", city: "Zwickau" });
    expect(draft.warnings.some((warning) => warning.code === "DEPARTMENT_ADDRESS_NOT_FOUND")).toBe(false);
    const body = JSON.stringify(JSON.parse(String((fetchImpl as unknown as { mock: { calls: Array<[unknown, { body: string }]> } }).mock.calls[0]![1].body)));
    expect(body).toContain("carrierAddress");
    expect(body).toContain("never the Abteilung");
  });

  it("compares streets, not towns", () => {
    expect(isForeignToDepartment("Mühlenweg 78", "Zwickau")).toBe(true);
    expect(isForeignToDepartment("Mühlenweg 78, D-37120 Bovenden", "Bovenden")).toBe(true);
    expect(isForeignToDepartment("Mühlenweg 7", "Zwickau")).toBe(false);
    expect(isForeignToDepartment("Rudolf-Diesel-Straße 2 D 14974 Ludwigsfelde, 14974 D 14974 Ludwigsfelde", "Ludwigsfelde")).toBe(false);
    expect(isForeignToDepartment("Büttenstr. 4, 08058 Zwickau-Pölbitz", "D 08058 Zwickau")).toBe(false);
    expect(isForeignToDepartment("Hauptstr. 5", "Zwickau", "Hauptstraße 5, 99999 Anderswo")).toBe(true);
  });
});
