"""
OpenF1 Tyre Degradation & Race Pace Analysis
Default worked example: 2023 Bahrain GP — Fernando Alonso (14) vs Carlos Sainz (55).
"""

from __future__ import annotations

import argparse
from pathlib import Path

import pandas as pd

from src.analysis import (
    apply_fuel_correction,
    build_driver_laps,
    clean_laps,
    fit_degradation,
    get_neutralized_laps,
)
from src.openf1_client import OpenF1Client
from src.plotting import (
    plot_fuel_correction_comparison,
    plot_race_pace_trace,
    plot_tyre_degradation_by_stint,
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Analyze F1 tyre degradation and race pace using OpenF1.")
    parser.add_argument("--year", type=int, default=2023, help="Season year (2023+)")
    parser.add_argument("--country", type=str, default="Bahrain", help="Grand Prix country name")
    parser.add_argument("--drivers", type=int, nargs="+", default=[14, 55], help="Driver numbers to compare")
    parser.add_argument(
        "--fuel-effect",
        type=float,
        default=0.06,
        help="Fuel burn-off effect in seconds/lap (default: 0.06 s/lap)",
    )
    parser.add_argument("--iqr-k", type=float, default=1.5, help="IQR multiplier for per-stint outlier detection")
    parser.add_argument("--output-dir", type=Path, default=Path("output"), help="Directory for charts and CSVs")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)

    client = OpenF1Client(cache_dir="data/cache")
    session = client.get_session(year=args.year, country_name=args.country, session_name="Race")
    session_key = int(session["session_key"])
    race_label = f"{args.year} {args.country} GP ({session.get('circuit_short_name', '')})"
    print(f"Loaded session: {race_label} [session_key={session_key}]")

    drivers_meta = {int(d["driver_number"]): d for d in client.get_drivers(session_key)}
    race_control = client.get_race_control(session_key)
    neutralized_laps = get_neutralized_laps(race_control)
    print(f"Neutralized laps (SC/VSC/Red): {sorted(neutralized_laps) if neutralized_laps else 'None'}")

    frames = []
    for drv_num in args.drivers:
        df_drv = build_driver_laps(client, session_key, drv_num, drivers_meta.get(drv_num))
        if df_drv.empty:
            print(f"Warning: no lap/stint data for driver {drv_num}")
            continue
        frames.append(df_drv)

    if not frames:
        raise RuntimeError("No driver data found.")

    df_all = pd.concat(frames, ignore_index=True)
    df_all = clean_laps(df_all, neutralized_laps=neutralized_laps, iqr_k=args.iqr_k)
    total_laps = int(df_all["lap_number"].max())
    df_all = apply_fuel_correction(df_all, total_laps=total_laps, fuel_effect_s_per_lap=args.fuel_effect)

    # Cleaning summary
    total_count = len(df_all)
    kept_count = int(df_all["is_clean"].sum())
    print(f"\n--- Data Cleaning Summary ({kept_count}/{total_count} laps kept) ---")
    print(df_all["exclude_reason"].value_counts().to_string())

    outliers = df_all[df_all["exclude_reason"] == "outlier_iqr"]
    if not outliers.empty:
        print("\nFlagged IQR outliers (worth explaining in report):")
        print(
            outliers[["driver_code", "stint_number", "compound", "lap_number", "tyre_age", "lap_duration"]]
            .to_string(index=False)
        )

    # Degradation fitting
    deg_raw = fit_degradation(df_all, y_col="lap_duration")
    deg_fuel = fit_degradation(df_all, y_col="lap_duration_fuel_corrected")

    summary = deg_raw.merge(
        deg_fuel[["driver_code", "stint_number", "deg_s_per_lap", "r_squared"]],
        on=["driver_code", "stint_number"],
        suffixes=("_raw", "_fuel"),
    )

    print("\n--- Tyre Degradation Summary (s/lap) ---")
    print(
        summary[
            [
                "driver_code",
                "stint_number",
                "compound",
                "n_clean_laps",
                "deg_s_per_lap_raw",
                "r_squared_raw",
                "deg_s_per_lap_fuel",
                "r_squared_fuel",
            ]
        ].to_string(index=False, float_format=lambda x: f"{x:.3f}")
    )

    # Pit stop summary
    pit_laps = df_all[df_all["is_pit_in_lap"]][["driver_code", "stint_number", "lap_number", "compound"]]
    print("\n--- Pit Stops (Pit-In Laps) ---")
    print(pit_laps.to_string(index=False))

    # Save CSV outputs
    df_all.to_csv(args.output_dir / "cleaned_laps.csv", index=False)
    summary.to_csv(args.output_dir / "degradation_summary.csv", index=False)

    # Generate charts
    plot_tyre_degradation_by_stint(
        df_all,
        deg_raw,
        race_label=race_label,
        out_path=args.output_dir / "01_tyre_degradation_by_stint.png",
    )
    plot_fuel_correction_comparison(
        df_all,
        deg_raw,
        deg_fuel,
        race_label=race_label,
        fuel_effect_s_per_lap=args.fuel_effect,
        out_path=args.output_dir / "02_fuel_correction_comparison.png",
    )
    plot_race_pace_trace(
        df_all,
        neutralized_laps=neutralized_laps,
        race_label=race_label,
        out_path=args.output_dir / "03_race_pace_trace.png",
    )
    print(f"\nSaved CSVs and 3 charts to: {args.output_dir.resolve()}")


if __name__ == "__main__":
    main()
