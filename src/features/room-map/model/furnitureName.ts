import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { type FurniturePlacement, resolveFurnitureType, resolveFurnitureVariant } from "@/shared/contracts/roomMap";

type Named = Pick<FurniturePlacement, "type" | "variant" | "label">;

// Earlier builds stored a piece's type or model name, in English or Turkish, as its label. Kept as a
// frozen list rather than read from the catalogues: only the active language's is loaded.
const NAMES_STORED_BEFORE = new Set([
  "Sofa", "Table", "Chair", "Bed", "Storage", "Plant", "Rug", "Kitchen", "Other", "Straight", "Corner, left",
  "Corner, right", "Dining", "Office", "Armchair", "Bench", "Desk", "Coffee", "Side", "Sideboard",
  "Bookshelf", "Wardrobe", "Nightstand", "TV unit", "Topiary", "Leafy", "Palm", "Rectangle", "Round",
  "Stool", "Beanbag", "Dresser", "Counter", "Island", "Fridge", "Kanepe", "Masa", "Sandalye", "Yatak",
  "Dolap", "Bitki", "Halı", "Mutfak", "Diğer", "Düz", "Köşe, sol", "Köşe, sağ", "Yemek", "Ofis", "Koltuk",
  "Bank", "Çalışma", "Sehpa", "Yan", "Konsol", "Kitaplık", "Gardırop", "Komodin", "TV ünitesi", "Top",
  "Yapraklı", "Palmiye", "Dikdörtgen", "Yuvarlak", "Tabure", "Armut koltuk", "Şifonyer", "Tezgâh", "Ada",
  "Buzdolabı",
]);

/** A model or type whose own word needs its category to name a piece: "Straight" of what? By
 *  `type` or `type.variant`; every other one names itself. The model list keeps the short word. */
const NAMED_WITH_CATEGORY: Readonly<Record<string, TranslationKey>> = {
  "sofa.straight": "roomMap:furniture.piece.straightSofa",
  "sofa.cornerLeft": "roomMap:furniture.piece.cornerSofaLeft",
  "sofa.cornerRight": "roomMap:furniture.piece.cornerSofaRight",
  "table.desk": "roomMap:furniture.piece.desk",
  "table.coffee": "roomMap:furniture.piece.coffeeTable",
  "table.dining": "roomMap:furniture.piece.diningTable",
  "table.side": "roomMap:furniture.piece.sideTable",
  "chair.dining": "roomMap:furniture.piece.diningChair",
  "chair.office": "roomMap:furniture.piece.officeChair",
  "plant.topiary": "roomMap:furniture.piece.topiary",
  "plant.leafy": "roomMap:furniture.piece.leafyPlant",
  "plant.palm": "roomMap:furniture.piece.palm",
  "rug.rectangle": "roomMap:furniture.piece.rectangularRug",
  "rug.round": "roomMap:furniture.piece.roundRug",
  "kitchen.counter": "roomMap:furniture.piece.kitchenCounter",
  "kitchen.island": "roomMap:furniture.piece.kitchenIsland",
  kitchen: "roomMap:furniture.piece.kitchenUnit",
  other: "roomMap:furniture.piece.other",
};

export function furnitureOwnName(item: Named): string | null {
  const label = item.label?.trim();
  return label && !NAMES_STORED_BEFORE.has(label) ? label : null;
}

export function furnitureName(item: Named, t: TFunction): string {
  const own = furnitureOwnName(item);
  if (own) return own;
  const type = resolveFurnitureType(item.type);
  const variant = resolveFurnitureVariant(item);
  const whole = NAMED_WITH_CATEGORY[variant ? `${type}.${variant}` : type];
  if (whole) return t(whole);
  return variant ? t(`roomMap:furniture.variant.${variant}`) : t(`roomMap:furniture.type.${type}`);
}
