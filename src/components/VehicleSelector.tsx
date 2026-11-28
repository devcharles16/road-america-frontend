
// src/components/VehicleSelector.tsx
//
// Year / make / model inputs with suggestions: curated U.S.-market make suggestions and NHTSA
// model suggestions for that exact make and year (not a verified U.S.-sales catalog). The
// inputs are free text, so any vehicle can be entered manually; saved values and field names
// are unchanged.
import { useState, useEffect, useRef, useMemo } from "react";
import { getCatalogMakes, lookupModels, getVehicleYears, type ModelLookupStatus } from "../services/nhtsaService";
import { rankSuggestions } from "../services/vehicleSearch";
import { ChevronDown, Loader2 } from "lucide-react";

interface VehicleSelectorProps {
    year: string;
    make: string;
    model: string;
    onChange: (field: "vehicleYear" | "vehicleMake" | "vehicleModel", value: string) => void;
    onBlur?: (field: "vehicleYear" | "vehicleMake" | "vehicleModel") => void; // Optional, to match existing flow
    className?: string;
}

export default function VehicleSelector({ year, make, model, onChange, className }: VehicleSelectorProps) {
    const years = useMemo(() => getVehicleYears(), []);
    const makeItems = useMemo(() => getCatalogMakes(), []);

    // Latest model lookup, tagged with the year+make it was for.
    const [lookup, setLookup] = useState<{ key: string; status: ModelLookupStatus; models: string[] } | null>(null);
    const lookupKey = year && make.trim() ? `${year}|${make}` : "";
    const current = lookup && lookup.key === lookupKey ? lookup : null;
    const loadingModels = lookupKey !== "" && !current;
    const models = current?.models ?? [];
    const modelStatus: ModelLookupStatus = current?.status ?? "empty";

    const [showMakeDropdown, setShowMakeDropdown] = useState(false);
    // True while the customer is typing a make (until blur, Enter or picking a suggestion).
    const [editingMake, setEditingMake] = useState(false);
    const [showModelDropdown, setShowModelDropdown] = useState(false);

    const makeRef = useRef<HTMLDivElement>(null);
    const modelRef = useRef<HTMLDivElement>(null);

    // Models for the selected year + make. A response for an earlier year/make is ignored.
    useEffect(() => {
        if (!lookupKey) return;
        let active = true;
        lookupModels(year, make).then((result) => {
            if (active) setLookup({ key: lookupKey, ...result });
        });
        return () => {
            active = false;
        };
    }, [lookupKey, year, make]);

    // Click outside to close dropdowns
    useEffect(() => {
        function handleClickOutside(event: MouseEvent) {
            if (makeRef.current && !makeRef.current.contains(event.target as Node)) {
                setShowMakeDropdown(false);
            }
            if (modelRef.current && !modelRef.current.contains(event.target as Node)) {
                setShowModelDropdown(false);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    const makeSuggestions = make.trim() ? rankSuggestions(makeItems, make) : [];
    const modelSuggestions = rankSuggestions(models, model);

    // -- Handlers --

    const handleYearChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
        onChange("vehicleYear", e.target.value);
        // When year changes, clear model as it might be invalid
        if (model) onChange("vehicleModel", "");
    };

    const handleMakeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = e.target.value;
        onChange("vehicleMake", val);
        setShowMakeDropdown(val.trim() !== "");
        setEditingMake(true);
        // Clear model when make changes
        if (model) onChange("vehicleModel", "");
    };

    const handleSelectMake = (val: string) => {
        onChange("vehicleMake", val);
        setShowMakeDropdown(false);
        setEditingMake(false);
        if (model) onChange("vehicleModel", "");
    };

    const handleModelChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        onChange("vehicleModel", e.target.value);
        setShowModelDropdown(true);
    };

    const handleSelectModel = (val: string) => {
        onChange("vehicleModel", val);
        setShowModelDropdown(false);
    };

    let lookupNote = "";
    if (year && make.trim() && !loadingModels) {
        if (modelStatus === "error") lookupNote = "Model suggestions are unavailable right now. Please type the model.";
        // Unlisted-make guidance waits until the make is confirmed (blur/Enter) while
        // matching suggestions are still on offer, so it doesn't flash during typing.
        else if (modelStatus === "unknown_make" && !(editingMake && makeSuggestions.length > 0))
            lookupNote = "Make not in our list. Please type the model.";
        else if (modelStatus === "empty") lookupNote = `No ${year} models listed for this make. Please type the model.`;
    }

    return (
        <div className={className}>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* YEAR */}
                <div className="relative">
                    <select
                        value={year}
                        onChange={handleYearChange}
                        aria-label="Vehicle year"
                        className="w-full h-10 appearance-none bg-gray-50 border border-gray-200 rounded-lg px-3 text-sm focus:bg-white focus:border-brand-red focus:ring-4 focus:ring-brand-red/10 outline-none transition-all font-medium text-gray-700"
                    >
                        <option value="">Year</option>
                        {years.map((y) => (
                            <option key={y} value={y}>
                                {y}
                            </option>
                        ))}
                    </select>
                    <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400">
                        <ChevronDown className="w-3 h-3" />
                    </div>
                </div>

                {/* MAKE */}
                <div className="relative" ref={makeRef}>
                    <input
                        type="text"
                        value={make}
                        onChange={handleMakeChange}
                        onFocus={() => {
                            if (make.trim()) setShowMakeDropdown(true);
                        }}
                        onBlur={() => setEditingMake(false)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") {
                                setEditingMake(false);
                                setShowMakeDropdown(false);
                            }
                        }}
                        placeholder="Make"
                        aria-label="Vehicle make"
                        className="w-full h-10 bg-gray-50 border border-gray-200 rounded-lg px-3 text-sm focus:bg-white focus:border-brand-red focus:ring-4 focus:ring-brand-red/10 outline-none transition-all font-medium text-gray-900 placeholder:text-gray-400"
                        autoComplete="off"
                    />

                    {/* Make Dropdown */}
                    {showMakeDropdown && makeSuggestions.length > 0 && (
                        <ul
                            onMouseDown={(e) => e.preventDefault()} // keep focus so the note doesn't flash before the click
                            className="absolute z-50 left-0 right-0 top-full mt-1 max-h-60 overflow-y-auto bg-white border border-gray-200 rounded-lg shadow-lg"
                        >
                            {makeSuggestions.map((m) => (
                                <li
                                    key={m}
                                    onClick={() => handleSelectMake(m)}
                                    className="px-4 py-2 text-sm text-gray-700 hover:bg-brand-red/5 hover:text-brand-red cursor-pointer"
                                >
                                    {m}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                {/* MODEL */}
                <div className="relative" ref={modelRef}>
                    <input
                        type="text"
                        value={model}
                        onChange={handleModelChange}
                        onFocus={() => {
                            if (models.length > 0) setShowModelDropdown(true);
                        }}
                        disabled={!year || !make} // Disable if no year/make
                        placeholder={loadingModels ? "Loading..." : "Model"}
                        aria-label="Vehicle model"
                        className={`w-full h-10 border border-gray-200 rounded-lg px-3 text-sm outline-none transition-all font-medium text-gray-900 placeholder:text-gray-400
            ${!year || !make ? "bg-gray-100 cursor-not-allowed opacity-70" : "bg-gray-50 focus:bg-white focus:border-brand-red focus:ring-4 focus:ring-brand-red/10"}
          `}
                        autoComplete="off"
                    />
                    {loadingModels && (
                        <div className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400">
                            <Loader2 className="w-3 h-3 animate-spin" />
                        </div>
                    )}

                    {/* Model Dropdown */}
                    {showModelDropdown && modelSuggestions.length > 0 && (
                        <ul className="absolute z-50 left-0 right-0 top-full mt-1 max-h-60 overflow-y-auto bg-white border border-gray-200 rounded-lg shadow-lg">
                            {modelSuggestions.map((m) => (
                                <li
                                    key={m}
                                    onClick={() => handleSelectModel(m)}
                                    className="px-4 py-2 text-sm text-gray-700 hover:bg-brand-red/5 hover:text-brand-red cursor-pointer"
                                >
                                    {m}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>
            <p className="mt-1.5 text-xs text-gray-500" aria-live="polite">
                {lookupNote && <span className="text-amber-700">{lookupNote} </span>}
                Not listed? Type the make and model yourself. Manual entry is fine for classic, imported or unlisted vehicles.
            </p>
        </div>
    );
}
