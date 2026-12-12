import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { GraptSettings } from "./settings.ts";

// Official Grapt two-tone chevron prompt mark (grapt-mark.svg).
const LOWER_ARM =
  "M416.4 -41.7C482.2 81 452.8 155.9 347.6 230.2C252.7 270 137.3 315.7 0 370C-11.1 373.6 -23.1 368.4 -28 357.9C-33 347.3 -29.2 334.7 -19.3 328.6C231.7 191.2 422 91.1 422 0C422 -29.6 401.9 -60.2 366.1 -92.7L388 -94.5Z";
const UPPER_ARM =
  "M0 -370C476.1 -181.7 690 -96.9 690 0C690 71.7 572.9 136.8 319 242.1C443.7 162.6 481.3 91.3 411.2 -38.9H411.1C367.5 -119.9 196.5 -210.5 -19.3 -328.6C-29.2 -334.7 -33 -347.3 -28 -357.9C-23.1 -368.4 -11.1 -373.6 0 -370Z";

export const graptClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("grapt"),
  label: "Grapt",
  settingsSchema: GraptSettings,
  acpRegistryAgentIds: ["grapt"],
  icon: {
    viewBox: "-40 -395 750 790",
    fill: { light: "#FF2494", dark: "#FF2494" },
    paths: [
      {
        d: LOWER_ARM,
        gradient: {
          x1: 483,
          y1: 60,
          x2: 69,
          y2: 310,
          stops: [
            { offset: 0, color: "#8F0E72" },
            { offset: 1, color: "#E01A8C" },
          ],
        },
      },
      {
        d: UPPER_ARM,
        gradient: {
          x1: 0,
          y1: -340,
          x2: 656,
          y2: 60,
          stops: [
            { offset: 0, color: "#FF2494" },
            { offset: 1, color: "#FF66BA" },
          ],
        },
      },
    ],
  },
});
