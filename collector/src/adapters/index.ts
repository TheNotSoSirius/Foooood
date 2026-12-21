// One adapter per store. Added one at a time (P2: Aldi first, then Patel Brothers, Jewel-Osco, Walmart).
// A store without an adapter is reported as "skipped" so its prices are simply marked stale.

import type { StoreAdapter } from "../types";
import { aldiAdapter } from "./aldi";
import { patelAdapter } from "./patel";
import { jewelAdapter, walmartAdapter } from "./flipp";
import { woodmansAdapter } from "./woodmans";

export const adapters: Record<string, StoreAdapter> = {
  aldi: aldiAdapter, //       P2 (done)
  patel: patelAdapter, //     P3: weekly flyer images, read by Claude in the Worker
  jewel: jewelAdapter, //     P3: weekly ad via Flipp (Jewel's own site and Instacart block automated browsers)
  walmart: walmartAdapter, // P3: Flipp flyer (walmart.com shows a "Robot or human" check)
  woodmans: woodmansAdapter, // shopwoodmans.com in-store prices (Instacart, like Aldi) + weekly flyer PDF
};
