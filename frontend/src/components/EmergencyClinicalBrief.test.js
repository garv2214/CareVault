import React from "react";
import { render, screen } from "@testing-library/react";
import EmergencyClinicalBrief from "./EmergencyClinicalBrief";

const baseBrief = {
  acuityLevel: "CRITICAL",
  news2Score: 11,
  recordsAnalyzed: 2,
  reason: "Suspected septic shock",
  priorityVitals: [
    {
      key: "spo2",
      name: "SpO2",
      value: 86,
      unit: "%",
      status: "CRITICAL",
      delta: "94 → 86",
      direction: "down",
    },
    {
      key: "heart_rate",
      name: "Heart Rate",
      value: 118,
      unit: "bpm",
      status: "ABNORMAL",
      delta: "96 → 118",
      direction: "up",
    },
    {
      key: "temperature",
      name: "Temperature",
      value: 37.1,
      unit: "°C",
      status: "NORMAL",
    },
  ],
  criticalLabFlags: ["WBC 14,210 /µL (leukocytosis)", "Lactate 3.2 mmol/L"],
  clinicalSummary: [
    "Severe hypoxemia (SpO2 86%) with tachycardia.",
    "Leukocytosis with elevated lactate.",
  ],
  immediateAttentionAreas: [
    "Repeat ABG and lactate within 1 hour",
    "Continuous SpO2 monitoring",
  ],
  activeMedications: [{ name: "Amoxicillin", dosage: "500mg", frequency: "BD" }],
  allergies: ["Penicillin"],
  source: "ai-emergency-brief",
};

describe("EmergencyClinicalBrief", () => {
  test("renders nothing when no brief is provided", () => {
    const { container } = render(<EmergencyClinicalBrief brief={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  test("renders acuity, NEWS2, ranked vitals with trend arrows, labs, summary, meds and disclaimer", () => {
    render(<EmergencyClinicalBrief brief={baseBrief} patientId="patient-42" />);

    expect(screen.getByLabelText("AI Emergency Clinical Brief")).toBeInTheDocument();
    expect(document.querySelector(".brief-acuity-badge")).toHaveTextContent("CRITICAL");
    expect(screen.getByText("NEWS2: 11")).toBeInTheDocument();
    expect(screen.getByText(/Suspected septic shock/)).toBeInTheDocument();
    expect(screen.getByText("patient-42")).toBeInTheDocument();

    const tiles = document.querySelectorAll(".brief-vital-tile");
    expect(tiles).toHaveLength(3);
    expect(tiles[0]).toHaveTextContent("SpO2");
    expect(tiles[0]).toHaveTextContent("86");
    expect(tiles[0]).toHaveTextContent("%");
    expect(tiles[0]).toHaveTextContent("▼ 94 → 86");
    expect(tiles[1]).toHaveTextContent("Heart Rate");
    expect(tiles[1]).toHaveTextContent("▲ 96 → 118");
    expect(tiles[2]).toHaveTextContent("Temperature");
    expect(tiles[2]).not.toHaveTextContent("▲");
    expect(tiles[2]).not.toHaveTextContent("▼");

    expect(screen.getByText("WBC 14,210 /µL (leukocytosis)")).toBeInTheDocument();
    expect(screen.getByText("Lactate 3.2 mmol/L")).toBeInTheDocument();
    expect(screen.getByText("Severe hypoxemia (SpO2 86%) with tachycardia.")).toBeInTheDocument();
    expect(screen.getByText("Repeat ABG and lactate within 1 hour")).toBeInTheDocument();
    expect(screen.getByText("Amoxicillin · 500mg · BD")).toBeInTheDocument();
    expect(screen.getByText("Penicillin")).toBeInTheDocument();
    expect(
      screen.getByText("AI Clinical Decision Support — Verify against bedside assessment")
    ).toBeInTheDocument();
    expect(screen.getByText("ai-emergency-brief")).toBeInTheDocument();
  });

  test("falls back to medications and allergies embedded in the brief and normalizes acuity casing", () => {
    render(
      <EmergencyClinicalBrief
        brief={{
          ...baseBrief,
          acuityLevel: "high",
          activeMedications: ["Insulin", "Metformin"],
          allergies: ["Sulfa"],
        }}
      />
    );

    expect(screen.getByText("HIGH")).toBeInTheDocument();
    expect(screen.getByText("Insulin")).toBeInTheDocument();
    expect(screen.getByText("Metformin")).toBeInTheDocument();
    expect(screen.getByText("Sulfa")).toBeInTheDocument();
  });

  test("prefers explicit medications prop over brief medications", () => {
    render(
      <EmergencyClinicalBrief
        brief={baseBrief}
        medications={[{ medication: "Noradrenaline", dosage: "0.1 mcg/kg/min" }]}
      />
    );

    expect(screen.getByText("Noradrenaline · 0.1 mcg/kg/min")).toBeInTheDocument();
    expect(screen.queryByText("Amoxicillin · 500mg · BD")).not.toBeInTheDocument();
  });
});
