"""Publication-ready matplotlib charts for tyre degradation and race pace."""

from __future__ import annotations

from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

COMPOUND_COLORS = {
    "SOFT": "#D92638",
    "MEDIUM": "#D99B00",
    "HARD": "#4B5563",
    "INTERMEDIATE": "#2E8B57",
    "WET": "#1E6BD6",
}

DRIVER_MARKERS = ["o", "s", "^", "D"]


def _style_ax(ax: plt.Axes) -> None:
    ax.grid(True, linestyle="--", alpha=0.35, linewidth=0.7)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)


def plot_tyre_degradation_by_stint(
    df: pd.DataFrame,
    deg_raw: pd.DataFrame,
    race_label: str,
    out_path: str | Path,
) -> None:
    """Plot clean lap time vs tyre age per driver & stint with linear degradation fits."""
    clean = df[df["is_clean"]].copy()
    drivers = list(clean["driver_code"].unique())

    fig, axes = plt.subplots(1, len(drivers), figsize=(7 * len(drivers), 5.5), sharey=True)
    if len(drivers) == 1:
        axes = [axes]

    for ax, drv in zip(axes, drivers):
        drv_df = clean[clean["driver_code"] == drv]
        drv_deg = deg_raw[deg_raw["driver_code"] == drv]
        drv_name = drv_df["driver_name"].iloc[0] if not drv_df.empty else drv
        team_name = drv_df["team_name"].iloc[0] if not drv_df.empty else ""

        for _, row in drv_deg.iterrows():
            stint = int(row["stint_number"])
            comp = row["compound"]
            color = COMPOUND_COLORS.get(comp, "#333333")
            stint_df = drv_df[drv_df["stint_number"] == stint]

            ax.scatter(
                stint_df["tyre_age"],
                stint_df["lap_duration"],
                color=color,
                alpha=0.85,
                s=45,
                edgecolors="white",
                linewidth=0.6,
                label=f"Stint {stint} ({comp}): {row['deg_s_per_lap']:+.3f} s/lap",
            )

            x_line = np.linspace(stint_df["tyre_age"].min(), stint_df["tyre_age"].max(), 50)
            y_line = row["intercept_s"] + row["deg_s_per_lap"] * x_line
            ax.plot(x_line, y_line, color=color, linewidth=2.0, linestyle="-")

        _style_ax(ax)
        ax.set_title(f"{drv_name} ({team_name})", fontsize=12, fontweight="bold", pad=10)
        ax.set_xlabel("Tyre Age (laps)", fontsize=10)
        ax.legend(loc="upper left", frameon=True, fontsize=8.5)

    axes[0].set_ylabel("Lap Time (s)", fontsize=10)
    fig.suptitle(f"{race_label} — Tyre Degradation by Stint (Raw Clean Laps)", fontsize=14, fontweight="bold", y=0.98)
    fig.tight_layout()
    fig.savefig(out_path, dpi=180, bbox_inches="tight")
    plt.close(fig)


def plot_fuel_correction_comparison(
    df: pd.DataFrame,
    deg_raw: pd.DataFrame,
    deg_fuel: pd.DataFrame,
    race_label: str,
    fuel_effect_s_per_lap: float,
    out_path: str | Path,
) -> None:
    """Compare raw vs fuel-corrected degradation rates across stints."""
    merged = deg_raw.merge(
        deg_fuel[["driver_code", "stint_number", "deg_s_per_lap"]],
        on=["driver_code", "stint_number"],
        suffixes=("_raw", "_fuel"),
    )
    labels = [f"{r['driver_code']} S{r['stint_number']} ({r['compound']})" for _, r in merged.iterrows()]
    x = np.arange(len(labels))
    width = 0.36

    fig, ax = plt.subplots(figsize=(10, 5.2))
    bars_raw = ax.bar(x - width / 2, merged["deg_s_per_lap_raw"], width, label="Raw Slope", color="#94A3B8")
    bars_fuel = ax.bar(
        x + width / 2,
        merged["deg_s_per_lap_fuel"],
        width,
        label=f"Fuel-Corrected ({fuel_effect_s_per_lap:.3f} s/lap burn)",
        color="#0F766E",
    )

    ax.axhline(0, color="#1F2937", linewidth=1.0)
    _style_ax(ax)
    ax.set_xticks(x)
    ax.set_xticklabels(labels, fontsize=9.5)
    ax.set_ylabel("Degradation Rate (s/lap)", fontsize=10)
    ax.set_title(
        f"{race_label} — Raw vs Fuel-Corrected Tyre Degradation",
        fontsize=13,
        fontweight="bold",
        pad=12,
    )
    ax.legend(frameon=True, fontsize=9.5)

    for bar in list(bars_raw) + list(bars_fuel):
        h = bar.get_height()
        va = "bottom" if h >= 0 else "top"
        offset = 0.004 if h >= 0 else -0.004
        ax.text(
            bar.get_x() + bar.get_width() / 2,
            h + offset,
            f"{h:+.3f}",
            ha="center",
            va=va,
            fontsize=8.5,
        )

    fig.tight_layout()
    fig.savefig(out_path, dpi=180, bbox_inches="tight")
    plt.close(fig)


def plot_race_pace_trace(
    df: pd.DataFrame,
    neutralized_laps: set[int],
    race_label: str,
    out_path: str | Path,
) -> None:
    """Plot full-race lap times highlighting pit stops, VSC, and notable outliers."""
    fig, ax = plt.subplots(figsize=(12, 5.8))
    drivers = list(df["driver_code"].unique())

    for idx, drv in enumerate(drivers):
        drv_df = df[df["driver_code"] == drv].sort_values("lap_number")
        color = drv_df["team_colour"].iloc[0]
        clean_df = drv_df[drv_df["is_clean"]]
        outlier_df = drv_df[drv_df["exclude_reason"] == "outlier_iqr"]

        ax.plot(
            clean_df["lap_number"],
            clean_df["lap_duration"],
            color=color,
            marker=DRIVER_MARKERS[idx % len(DRIVER_MARKERS)],
            markersize=4,
            linewidth=1.5,
            alpha=0.9,
            label=f"{drv} (clean)",
        )

        if not outlier_df.empty:
            ax.scatter(
                outlier_df["lap_number"],
                outlier_df["lap_duration"],
                color=color,
                marker="x",
                s=70,
                linewidth=2,
                zorder=5,
                label=f"{drv} (IQR outlier)",
            )
            for _, o in outlier_df.iterrows():
                ax.annotate(
                    f"{drv} L{int(o['lap_number'])} ({o['lap_duration']:.2f}s)",
                    xy=(o["lap_number"], o["lap_duration"]),
                    xytext=(6, 6),
                    textcoords="offset points",
                    fontsize=8,
                    color=color,
                    fontweight="bold",
                )

        # Mark pit-in laps with vertical dashed lines
        pit_laps = drv_df[drv_df["is_pit_in_lap"]]["lap_number"].tolist()
        for pl in pit_laps:
            ax.axvline(pl, color=color, linestyle=":", alpha=0.45, linewidth=1.2)

    if neutralized_laps:
        vsc_min, vsc_max = min(neutralized_laps), max(neutralized_laps)
        ax.axvspan(vsc_min - 0.5, vsc_max + 0.5, color="#F59E0B", alpha=0.18, label=f"VSC/SC (L{vsc_min}-L{vsc_max})")

    _style_ax(ax)
    ax.set_xlabel("Lap Number", fontsize=10)
    ax.set_ylabel("Lap Time (s)", fontsize=10)
    ax.set_title(
        f"{race_label} — Race Pace Trace, Pit Stops & Outliers",
        fontsize=13,
        fontweight="bold",
        pad=12,
    )
    # Keep y-axis focused on racing laps (exclude extreme pit/VSC spikes if they distort scale)
    clean_vals = df[df["is_clean"]]["lap_duration"]
    outlier_vals = df[df["exclude_reason"] == "outlier_iqr"]["lap_duration"]
    y_max = max(clean_vals.max(), outlier_vals.max() if not outlier_vals.empty else clean_vals.max()) + 0.8
    y_min = clean_vals.min() - 0.8
    ax.set_ylim(y_min, y_max)
    ax.legend(loc="upper right", frameon=True, fontsize=8.5, ncol=2)

    fig.tight_layout()
    fig.savefig(out_path, dpi=180, bbox_inches="tight")
    plt.close(fig)
