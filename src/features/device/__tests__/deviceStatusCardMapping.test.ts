import { describe, expect, it } from "vitest";

import { mapHealthSteps } from "../deviceStatusCard";
import type { HealthCheckView } from "@/shared/contracts/device";

function check(steps: HealthCheckView["steps"]): HealthCheckView {
  return {
    pass: steps.every((step) => step.pass),
    checkedAtUnixMs: 0,
    roundTripMs: null,
    firmwareVersion: null,
    advertisedFirmwareProfile: null,
    steps,
  };
}

describe("health step mapping", () => {
  it("names a known code from the catalogue and keeps only its data", () => {
    const mapped = mapHealthSteps(
      check([
        { step: "PORT_VISIBLE", pass: true, code: "PORT_VISIBLE", message: "visible", details: null },
        { step: "PORT_SUPPORTED", pass: false, code: "PORT_UNSUPPORTED", message: "choose another port", details: null },
        { step: "CONNECT_AND_VERIFY", pass: false, code: "CONNECT_FAILED", message: "failed", details: "check cable" },
      ]),
    );

    expect(mapped).toEqual([
      {
        step: "PORT_VISIBLE",
        pass: true,
        code: "PORT_VISIBLE",
        text: {
          labelKey: "device:healthCheck.serialHealthCodes.PORT_VISIBLE.label",
          hintKey: "device:healthCheck.serialHealthCodes.PORT_VISIBLE.hint",
          details: null,
        },
        message: "visible",
        details: null,
      },
      {
        step: "PORT_SUPPORTED",
        pass: false,
        code: "PORT_UNSUPPORTED",
        text: {
          labelKey: "device:healthCheck.serialHealthCodes.PORT_UNSUPPORTED.label",
          hintKey: "device:healthCheck.serialHealthCodes.PORT_UNSUPPORTED.hint",
          details: null,
        },
        message: "choose another port",
        details: null,
      },
      {
        step: "CONNECT_AND_VERIFY",
        pass: false,
        code: "CONNECT_FAILED",
        text: {
          labelKey: "device:healthCheck.serialHealthCodes.CONNECT_FAILED.label",
          hintKey: "device:healthCheck.serialHealthCodes.CONNECT_FAILED.hint",
          details: "check cable",
        },
        message: "failed",
        details: "check cable",
      },
    ]);
  });

  it("puts the steps in the order the check runs them", () => {
    const mapped = mapHealthSteps(
      check([
        { step: "CONNECT_AND_VERIFY", pass: true, code: "CONNECT_OK", message: "connected", details: null },
        { step: "PORT_VISIBLE", pass: true, code: "PORT_VISIBLE", message: "visible", details: null },
        { step: "PORT_SUPPORTED", pass: true, code: "PORT_SUPPORTED", message: "supported", details: null },
      ]),
    );

    expect(mapped.map((step) => step.step)).toEqual(["PORT_VISIBLE", "PORT_SUPPORTED", "CONNECT_AND_VERIFY"]);
  });

  it("leaves an unknown code to Rust's message", () => {
    const mapped = mapHealthSteps(
      check([{ step: "PORT_VISIBLE", pass: false, code: "HEALTH_CHECK_NOT_AVAILABLE", message: "bridge missing", details: null }]),
    );

    expect(mapped[0]).toMatchObject({ text: null, message: "bridge missing" });
  });
});

describe("a check that fails on the way, in the user's language", () => {
  it("says the connection was lost when the port fails mid-handshake, with the port's error", () => {
    const [mapped] = mapHealthSteps(
      check([
        { step: "CONNECT_AND_VERIFY", pass: false, code: "SERIAL_HEALTH_IO_ERROR", message: "failed", details: "could not read the reply: device not configured" },
      ]),
    );

    expect(mapped!.text).toEqual({
      labelKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_IO_ERROR.label",
      hintKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_IO_ERROR.hint",
      details: "could not read the reply: device not configured",
    });
  });
});
