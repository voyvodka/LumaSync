import { describe, expect, it } from "vitest";

import { codedFailureCopy, mapHealthSteps } from "../deviceStatusCard";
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

// A failed connect used to read "Connection attempt failed" whatever Rust
// said, with Rust's English appended; the catalogue already had the words.
describe("connect failures in the user's language", () => {
  it.each([
    "PORT_UNSUPPORTED",
    "CONNECT_PERMISSION_DENIED",
    "CONNECT_IO_ERROR",
    "CONNECT_TIMEOUT",
  ] as const)("names %s from the catalogue", (code) => {
    expect(codedFailureCopy(code, "os error 16")).toEqual({
      titleKey: `device:healthCheck.serialHealthCodes.${code}.label`,
      bodyKey: `device:healthCheck.serialHealthCodes.${code}.hint`,
      // The OS error is data and stays; Rust's sentence never reaches the card.
      details: "os error 16",
    });
  });

  it("keeps the generic copy and Rust's text for a code it does not know", () => {
    expect(codedFailureCopy("CONNECT_SOMETHING_NEW", "raw")).toEqual({
      titleKey: "device:status.errorTitle",
      bodyKey: "device:status.errorBody",
      details: "raw",
    });
  });

  it("says the port failed, not that the firmware stayed silent, when the handshake carries the port's error", () => {
    const step = (details: string | null) =>
      mapHealthSteps({
        pass: false,
        steps: [{ step: "HANDSHAKE", pass: false, code: "SERIAL_HEALTH_HANDSHAKE_TIMEOUT", message: "failed", details }],
      })[0]!.text!;

    expect(step("could not read the reply: device not configured")).toMatchObject({
      hintKey: "device:healthCheck.portError.hint",
      details: "could not read the reply: device not configured",
    });
    expect(step(null)).toMatchObject({
      hintKey: "device:healthCheck.serialHealthCodes.SERIAL_HEALTH_HANDSHAKE_TIMEOUT.hint",
      details: null,
    });
  });
});
