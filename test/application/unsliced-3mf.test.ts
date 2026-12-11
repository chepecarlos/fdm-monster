import path from "node:path";
import AdmZip from "adm-zip";
import { ThreeMFParser, threeMfHasGcode } from "@/utils/parsers/3mf.parser";

const testData = path.join(__dirname, "..", "api", "test-data");

describe("Unsliced 3MF detection", () => {
  it("detects sliced G-code inside a .gcode.3mf", () => {
    expect(threeMfHasGcode(new AdmZip(path.join(testData, "bambu.gcode.3mf")))).toBe(true);
    expect(threeMfHasGcode(new AdmZip(path.join(testData, "bambu-2-plates.gcode.3mf")))).toBe(true);
  });

  it("flags a project 3MF without G-code", () => {
    expect(threeMfHasGcode(new AdmZip(path.join(testData, "bambu-2-plates.3mf")))).toBe(false);
    expect(threeMfHasGcode(new AdmZip(path.join(testData, "Shape-Box.3mf")))).toBe(false);
  });

  it("exposes hasGcode in the parsed metadata", async () => {
    const parser = new ThreeMFParser();
    const sliced = await parser.parse(path.join(testData, "bambu.gcode.3mf"));
    const project = await parser.parse(path.join(testData, "bambu-2-plates.3mf"));

    expect(sliced.normalized.hasGcode).toBe(true);
    expect(project.normalized.hasGcode).toBe(false);
  });
});
