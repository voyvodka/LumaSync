import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import type { LampFamily } from "@/features/room-view/model/lampFamily";

import type { ViewLight } from "../../model/viewLights";

// Spelled out so the key check sees every one: a fixture is not a contract value it could read.
export const FAMILY_KEY = {
  playBar: "roomMap:view.family.playBar",
  lightstrip: "roomMap:view.family.lightstrip",
  floorLamp: "roomMap:view.family.floorLamp",
  signe: "roomMap:view.family.signe",
  tableLamp: "roomMap:view.family.tableLamp",
  pendant: "roomMap:view.family.pendant",
  ceiling: "roomMap:view.family.ceiling",
  go: "roomMap:view.family.go",
  iris: "roomMap:view.family.iris",
  bloom: "roomMap:view.family.bloom",
  spot: "roomMap:view.family.spot",
  wall: "roomMap:view.family.wall",
  tube: "roomMap:view.family.tube",
  bulb: "roomMap:view.family.bulb",
  hexPanels: "roomMap:view.family.hexPanels",
  squarePanels: "roomMap:view.family.squarePanels",
  trianglePanels: "roomMap:view.family.trianglePanels",
  lightLines: "roomMap:view.family.lightLines",
  neonRope: "roomMap:view.family.neonRope",
  glowColumn: "roomMap:view.family.glowColumn",
  ceilingPanel: "roomMap:view.family.ceilingPanel",
  wallWasher: "roomMap:view.family.wallWasher",
  headset: "roomMap:view.family.headset",
  headsetStand: "roomMap:view.family.headsetStand",
  keyboard: "roomMap:view.family.keyboard",
  keyboardCompact: "roomMap:view.family.keyboardCompact",
  keypad: "roomMap:view.family.keypad",
  mouse: "roomMap:view.family.mouse",
  mousePad: "roomMap:view.family.mousePad",
  gamepad: "roomMap:view.family.gamepad",
  wheel: "roomMap:view.family.wheel",
  speakers: "roomMap:view.family.speakers",
  microphone: "roomMap:view.family.microphone",
  laptop: "roomMap:view.family.laptop",
  pcTower: "roomMap:view.family.pcTower",
  pcShowcase: "roomMap:view.family.pcShowcase",
  gamingChair: "roomMap:view.family.gamingChair",
  deskDevice: "roomMap:view.family.deskDevice",
} as const satisfies Record<LampFamily, string>;

/** A light's facts in reading order — zone, fixture, how many lights — each left out when it is not
 *  known, so nothing is shown as a guess. */
export function useViewLightFacts(): (light: ViewLight) => string {
  const { t } = useTranslation();
  return useCallback(
    (light: ViewLight) => {
      if (light.kind === "decor") return t("roomMap:inspector.decorNotDriven");
      const parts = [
        light.zone,
        light.family ? t(FAMILY_KEY[light.family]) : undefined,
        light.lightCount !== null && light.lightCount > 1 ? t("roomMap:view.lightCount", { count: light.lightCount }) : undefined,
      ];
      return parts.filter((part): part is string => !!part).join(" · ");
    },
    [t],
  );
}
