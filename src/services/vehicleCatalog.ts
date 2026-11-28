// src/services/vehicleCatalog.ts
//
// Curated list of U.S.-market vehicle makes (cars, SUVs, pickups, vans and the commercial
// trucks these brands sell), current and discontinued, used for make SUGGESTIONS only.
// It is a hand-picked list, not a verified U.S.-sales catalog, and it does not restrict
// makes by model year. Customers can always type a make that is not listed.
//
// Why a curated list: NHTSA vPIC (our free data source) is a VIN-decoding reference, not a
// sales catalog. Its make lists include ~400 manufacturers for car/truck/MPV types (coach
// builders, trailer and specialty truck makers, importers) with no "sold in the U.S."
// attribute, and manufacturer country says nothing about the U.S. market. Model suggestions
// come from vPIC by exact make ID + selected model year + vehicle type (nhtsaService.ts).
//
// - `name` is the vPIC MakeName, uppercase. It is the value saved as `vehicleMake`, the same
//   format customers already submitted, so downstream pricing, HubSpot and booking are
//   unchanged.
// - `makeId` is the vPIC MakeId (looked up in vPIC on 2026-11-28).
// - `aliases`: extra search terms only; selecting the suggestion saves `name`.
// - `modelPrefix`: for a brand vPIC files under another make (Scion under Toyota).

export interface CatalogMake {
  name: string;
  makeId: number;
  aliases?: string[];
  modelPrefix?: string;
}

export const US_MAKES: CatalogMake[] = [
  { name: "ACURA", makeId: 475 },
  { name: "ALFA ROMEO", makeId: 493 },
  { name: "AMERICAN MOTORS", makeId: 1124, aliases: ["AMC"] },
  { name: "ASTON MARTIN", makeId: 440 },
  { name: "AUDI", makeId: 582 },
  { name: "BENTLEY", makeId: 583 },
  { name: "BMW", makeId: 452 },
  { name: "BUICK", makeId: 468 },
  { name: "CADILLAC", makeId: 469 },
  { name: "CHEVROLET", makeId: 467, aliases: ["CHEVY"] },
  { name: "CHRYSLER", makeId: 477 },
  { name: "DAEWOO", makeId: 1077 },
  { name: "DAIHATSU", makeId: 847 },
  { name: "DATSUN", makeId: 5657 },
  { name: "DELOREAN", makeId: 13022 },
  { name: "DODGE", makeId: 476 },
  { name: "EAGLE", makeId: 2408 },
  { name: "FERRARI", makeId: 603 },
  { name: "FIAT", makeId: 492 },
  { name: "FISKER", makeId: 11856 },
  { name: "FORD", makeId: 460 },
  { name: "GENESIS", makeId: 5083 },
  { name: "GEO", makeId: 1146 },
  { name: "GMC", makeId: 472 },
  { name: "HONDA", makeId: 474 },
  { name: "HUMMER", makeId: 951 },
  { name: "HYUNDAI", makeId: 498 },
  { name: "INEOS", makeId: 12360 },
  { name: "INFINITI", makeId: 480 },
  { name: "ISUZU", makeId: 542 },
  { name: "JAGUAR", makeId: 442 },
  { name: "JEEP", makeId: 483 },
  { name: "KARMA", makeId: 5122 },
  { name: "KIA", makeId: 499 },
  { name: "LAMBORGHINI", makeId: 502 },
  { name: "LAND ROVER", makeId: 444 },
  { name: "LEXUS", makeId: 515 },
  { name: "LINCOLN", makeId: 464 },
  { name: "LOTUS", makeId: 466 },
  { name: "LUCID", makeId: 10919 },
  { name: "MASERATI", makeId: 443 },
  { name: "MAYBACH", makeId: 533 },
  { name: "MAZDA", makeId: 473 },
  { name: "MCLAREN", makeId: 2236 },
  { name: "MERCEDES-BENZ", makeId: 449 },
  { name: "MERCURY", makeId: 465 },
  { name: "MERKUR", makeId: 5468 },
  { name: "MINI", makeId: 456 },
  { name: "MITSUBISHI", makeId: 481 },
  { name: "NISSAN", makeId: 478 },
  { name: "OLDSMOBILE", makeId: 4162 },
  { name: "PEUGEOT", makeId: 5554 },
  { name: "PLYMOUTH", makeId: 2409 },
  { name: "POLESTAR", makeId: 10224 },
  { name: "PONTIAC", makeId: 536 },
  { name: "PORSCHE", makeId: 584 },
  { name: "RAM", makeId: 496 },
  { name: "RENAULT", makeId: 13647 },
  { name: "RIVIAN", makeId: 10887 },
  { name: "ROLLS-ROYCE", makeId: 445 },
  { name: "SAAB", makeId: 572 },
  { name: "SATURN", makeId: 1056 },
  { name: "SCION", makeId: 448, modelPrefix: "SCION " },
  { name: "SMART", makeId: 504 },
  { name: "SUBARU", makeId: 523 },
  { name: "SUZUKI", makeId: 509 },
  { name: "TESLA", makeId: 441 },
  { name: "TOYOTA", makeId: 448 },
  { name: "VINFAST", makeId: 11366 },
  { name: "VOLKSWAGEN", makeId: 482, aliases: ["VW"] },
  { name: "VOLVO", makeId: 485 },
  { name: "YUGO", makeId: 5553 },
];

/** Catalog entry for a saved make value, case-insensitive (manual values return undefined). */
export function findCatalogMake(name: string): CatalogMake | undefined {
  const key = name.trim().toUpperCase();
  return US_MAKES.find((m) => m.name === key);
}

/** True when the text exactly matches a listed make or one of its aliases (case/space-insensitive). */
export function isKnownMakeOrAlias(text: string): boolean {
  const key = text.trim().toUpperCase();
  return key !== "" && US_MAKES.some((m) => m.name === key || (m.aliases ?? []).includes(key));
}
