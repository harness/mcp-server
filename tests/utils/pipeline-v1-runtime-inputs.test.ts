import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { buildV1RuntimeInputsBody } from "../../src/utils/pipeline-v1-runtime-inputs.js";

describe("buildV1RuntimeInputsBody", () => {
  it.each([
    { name: "object inputs", inputs: { run_wiz: "No", dry_run: false } },
    { name: "YAML inputs without the inputs root", inputs: 'run_wiz: "No"\ndry_run: false\n' },
  ])("keeps Yes/No strings and booleans distinct for a YAML 1.1 reader: $name", ({ inputs }) => {
    const { inputs_yaml } = buildV1RuntimeInputsBody({ inputs });
    expect(YAML.parse(inputs_yaml as string, { version: "1.1" })).toEqual({
      inputs: { run_wiz: "No", dry_run: false },
    });
  });
});
