import { useCallback, useEffect, useRef, useState } from "react";
import type { SerialBaud } from "@/shared/contracts/device";
import { shellStore } from "../persistence/shellStore";
import { listenSerialPortsChanged } from "./deviceEventsApi";
import { persistSerialPort } from "./outputChannelPersistence";
import {
  connectSerialPort,
  listSerialPorts,
  runSerialHealthCheck,
} from "./deviceConnectionApi";
import { connectionEvents as defaultConnectionEvents } from "./connectionEvents";
import { firmwareProfileEvents as defaultFirmwareProfileEvents } from "./firmwareProfileEvents";
import { createDeviceConnectionController } from "./state/deviceConnectionController";
import { localOutputs } from "./state/localOutputsStore";
import { releaseOthersInApp } from "./state/releaseOthers";
import { DEFAULT_STATE } from "./state/connectionStateHelpers";
import type { DeviceConnectionController, DeviceConnectionControllerState } from "./state/connectionTypes";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { LightRow } from "@/shared/contracts/lights";
import { portOf, primaryStripRow } from "@/features/lights/model/stripRows";

export interface UseDeviceConnectionResult extends DeviceConnectionControllerState {
  isConnected: boolean;
  selectPort: (portName: string | null) => void;
  connectSelectedPort: () => Promise<boolean>;
  runHealthCheck: (madeWith: string, baudRate?: SerialBaud) => Promise<void>;
}

async function savedLights(): Promise<readonly LightRow[]> {
  return (lightsStore.store.get().snapshot ?? (await lightsStore.refresh()))?.lights ?? [];
}

export function useDeviceConnection(): UseDeviceConnectionResult {
  // `null` until the lights are known. The controller waits for it: built before, it was torn down and
  // built again once the port arrived, and every mount scanned the ports and read the registry twice.
  const [initialStore, setInitialStore] = useState<{ lastSuccessfulPort: string | undefined } | null>(null);
  const initialLastSuccessfulPort = initialStore?.lastSuccessfulPort;

  useEffect(() => {
    let cancelled = false;

    const loadInitialStoreState = async () => {
      const port = (await savedLights()).map(portOf).find((candidate) => candidate !== null);
      if (!cancelled) setInitialStore({ lastSuccessfulPort: port ?? undefined });
    };

    void loadInitialStoreState();

    return () => {
      cancelled = true;
    };
  }, []);

  // Built inside the effect, never in render: the controller is disposed on
  // unmount for good, and StrictMode's rehearsal unmount used to dispose the
  // only instance a memo held. With no saved port nothing re-created it, so in
  // dev the shell's copy stopped hearing its siblings and read "USB OFF"
  // beside a connected strip.
  const controllerRef = useRef<DeviceConnectionController | null>(null);
  const [state, setState] = useState<DeviceConnectionControllerState>(() => ({
    ...DEFAULT_STATE,
    lastSuccessfulPort: initialLastSuccessfulPort,
  }));

  useEffect(() => {
    if (initialStore === null) return undefined;
    const controller = createDeviceConnectionController({
      listSerialPorts,
      // With the chip of the strip on that port, else of the one this port becomes.
      connectSerialPort: async (portName: string) => {
        const lights = await savedLights();
        const strip = lights.find((light) => portOf(light) === portName) ?? primaryStripRow(lights);
        return connectSerialPort(portName, strip?.hardware.chipType);
      },
      localOutputs,
      runSerialHealthCheck,
      persistLastSuccessfulPort: async (portName, firmware) => {
        await persistSerialPort((update) => shellStore.update(update), portName, firmware);
      },
      initialLastSuccessfulPort,
      connectionEvents: defaultConnectionEvents,
      firmwareProfileEvents: defaultFirmwareProfileEvents,
      listenSerialPortsChanged,
      releaseOtherOutputs: releaseOthersInApp,
    });
    controllerRef.current = controller;
    setState(controller.getState());
    const unsubscribe = controller.subscribe((next) => {
      setState(next);
    });

    void controller.initialize();

    return () => {
      unsubscribe();
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [initialStore, initialLastSuccessfulPort]);

  const selectPort = useCallback((portName: string | null) => {
    controllerRef.current?.selectPort(portName);
  }, []);
  const connectSelectedPort = useCallback(
    async () => (await controllerRef.current?.connectSelectedPort()) ?? false,
    [],
  );
  const runHealthCheck = useCallback(async (madeWith: string, baudRate?: SerialBaud) => {
    await controllerRef.current?.runHealthCheck(madeWith, baudRate);
  }, []);

  return {
    ...state,
    isConnected: Boolean(state.connectedPort),
    selectPort,
    connectSelectedPort,
    runHealthCheck,
  };
}
