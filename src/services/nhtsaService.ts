// src/services/nhtsaService.ts
//
// Vehicle make/model suggestions: curated U.S.-market make suggestions plus NHTSA model
// suggestions. This is not a verified U.S.-sales catalog.
// - Makes: the curated list in vehicleCatalog.ts, the same for every model year.
//   (Previously: every make vPIC lists for car/truck/MPV types, ~400 including trailer,
//   bus and specialty-truck builders.)
// - Models: NHTSA vPIC, queried by EXACT make ID + model year + vehicle type (car, truck,
//   MPV). The previous query used the make NAME, which vPIC matches loosely ("FORD" also
//   returned "AFFORDABLE TRAILERS", "BRADFORD BUILT", ...), and no vehicle type (so it
//   included motorcycles, buses and trailers).
// - Suggestions only. Customers can always type a make/model manually. Saved values keep
//   their existing uppercase format, so downstream pricing/HubSpot/booking are unchanged.

import { US_MAKES, findCatalogMake } from "./vehicleCatalog.ts";

const BASE_URL = "https://vpic.nhtsa.dot.gov/api/vehicles";
const VEHICLE_TYPES = ["car", "truck", "mpv"] as const;
const REQUEST_TIMEOUT_MS = 10_000;

export interface NhtsaMake {
    MakeId: number;
    MakeName: string;
    VehicleTypeId: number;
    VehicleTypeName: string;
}

export interface NhtsaModel {
    Make_ID: number;
    Make_Name: string;
    Model_ID: number;
    Model_Name: string;
}

/**
 * ok: models found. empty: no year/make yet, or vPIC lists no models for that year.
 * unknown_make: a manually typed make that is not in the catalog (model is typed manually).
 * error: the lookup failed (network, timeout, bad response); not cached.
 */
export type ModelLookupStatus = "ok" | "empty" | "unknown_make" | "error";
export interface ModelLookupResult {
    status: ModelLookupStatus;
    models: string[];
}

type FetchLike = (
    url: string,
    init?: { signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const cachedModels = new Map<string, string[]>();

/** Test helper: clear the in-memory model cache. */
export function clearVehicleLookupCache(): void {
    cachedModels.clear();
}

/** Curated make suggestions (name + search aliases). Not filtered by model year. */
export function getCatalogMakes(): Array<{ name: string; aliases?: string[] }> {
    return US_MAKES.map((m) => ({ name: m.name, aliases: m.aliases }));
}

/** Kept for existing callers: curated make names. No network request. */
export async function fetchNhtsaMakes(): Promise<string[]> {
    return US_MAKES.map((m) => m.name);
}

/** Models for a model year and catalog make, with a status for the UI. */
export async function lookupModels(
    year: string,
    make: string,
    fetchImpl: FetchLike = (url, init) => globalThis.fetch(url, init)
): Promise<ModelLookupResult> {
    if (!/^\d{4}$/.test(year) || !make.trim()) return { status: "empty", models: [] };
    const entry = findCatalogMake(make);
    if (!entry) return { status: "unknown_make", models: [] };

    const cacheKey = `${entry.name}|${year}`;
    const cached = cachedModels.get(cacheKey);
    if (cached) return { status: cached.length ? "ok" : "empty", models: cached };

    try {
        const results = await Promise.all(
            VEHICLE_TYPES.map(async (type) => {
                const url = `${BASE_URL}/GetModelsForMakeIdYear/makeId/${entry.makeId}/modelyear/${year}/vehicletype/${type}?format=json`;
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
                try {
                    const res = await fetchImpl(url, { signal: controller.signal });
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    const body = (await res.json()) as { Results?: NhtsaModel[] };
                    if (!Array.isArray(body?.Results)) throw new Error("Unexpected response");
                    return body.Results;
                } finally {
                    clearTimeout(timer);
                }
            })
        );

        const unique = new Set<string>();
        for (const m of results.flat()) {
            if (m.Make_ID !== entry.makeId || typeof m.Model_Name !== "string") continue; // exact make only
            let name = m.Model_Name.trim().toUpperCase();
            if (entry.modelPrefix) {
                // Brand filed under another make (Scion under Toyota): keep only its models.
                if (!name.startsWith(entry.modelPrefix)) continue;
                name = name.slice(entry.modelPrefix.length).trim();
            } else if (entry.name === "TOYOTA" && name.startsWith("SCION ")) {
                continue; // Scion models are offered under SCION
            }
            if (name) unique.add(name);
        }
        const models = [...unique].sort((a, b) => a.localeCompare(b));
        cachedModels.set(cacheKey, models);
        return { status: models.length ? "ok" : "empty", models };
    } catch (error) {
        console.error(`Vehicle model lookup failed for ${year} ${make}:`, error);
        return { status: "error", models: [] };
    }
}

/** Kept for existing callers: model names only (empty on any failure). */
export async function fetchNhtsaModels(year: string, make: string): Promise<string[]> {
    return (await lookupModels(year, make)).models;
}

/** Model years offered: next year down to 1980. */
export function getVehicleYears(): string[] {
    const currentYear = new Date().getFullYear();
    const nextYear = currentYear + 1;
    const years: string[] = [];
    for (let y = nextYear; y >= 1980; y--) {
        years.push(String(y));
    }
    return years;
}
