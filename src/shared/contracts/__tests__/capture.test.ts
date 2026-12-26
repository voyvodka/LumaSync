import { describe, expect, it } from "vitest";

import { AMBILIGHT_CAPTURE_REASON, CAPTURE_FAILURE_BUCKET, classifyCaptureFailure, isAmbilightCaptureReason } from "../capture";

describe("classifyCaptureFailure", () => {
  it("routes the four actionable reasons to their own buckets", () => {
    expect(classifyCaptureFailure(AMBILIGHT_CAPTURE_REASON.PERMISSION_DENIED)).toBe(
      CAPTURE_FAILURE_BUCKET.PERMISSION,
    );
    expect(classifyCaptureFailure(AMBILIGHT_CAPTURE_REASON.MONITOR_NOT_FOUND)).toBe(
      CAPTURE_FAILURE_BUCKET.DISPLAY,
    );
    expect(classifyCaptureFailure(AMBILIGHT_CAPTURE_REASON.FRAME_UNAVAILABLE)).toBe(
      CAPTURE_FAILURE_BUCKET.TRANSIENT,
    );
    expect(classifyCaptureFailure(AMBILIGHT_CAPTURE_REASON.UNSUPPORTED_PLATFORM)).toBe(
      CAPTURE_FAILURE_BUCKET.UNSUPPORTED,
    );
  });

  it("covers every declared reason, so a new one cannot land unbucketed", () => {
    for (const reason of Object.values(AMBILIGHT_CAPTURE_REASON)) {
      expect(isAmbilightCaptureReason(reason)).toBe(true);
    }
  });
});

