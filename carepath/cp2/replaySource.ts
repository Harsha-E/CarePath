/**
 * Deterministic replay SensorFrameSource for automated Node/CI tests.
 */

import type { RawSensorSample, SensorCapabilities, SensorFrameSource } from "./types.ts";

export class ReplaySensorSource implements SensorFrameSource {
  readonly capabilities: SensorCapabilities;
  private readonly samples: RawSensorSample[];
  private stopped = false;

  constructor(
    samples: RawSensorSample[],
    capabilities?: Partial<SensorCapabilities>
  ) {
    this.samples = samples;
    this.capabilities = {
      hasAccel: capabilities?.hasAccel ?? samples.some((s) => s.accelWithGravity !== null || s.linearAccel !== null),
      hasGyro: capabilities?.hasGyro ?? samples.some((s) => s.gyroRadPerSec !== null),
      hasRawMag: capabilities?.hasRawMag ?? samples.some((s) => s.magUt !== null),
      hasOsHeading: capabilities?.hasOsHeading ?? samples.some((s) => s.osHeading !== null),
    };
  }

  async start(
    onSample: (sample: RawSensorSample) => void,
    _onError: (error: Error) => void
  ): Promise<void> {
    this.stopped = false;
    for (const sample of this.samples) {
      if (this.stopped) break;
      onSample(sample);
    }
  }

  stop(): void {
    this.stopped = true;
  }
}
