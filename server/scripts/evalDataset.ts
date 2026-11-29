/**
 * Ground-truth Q&A pairs for RAG evaluation.
 *
 * IMPORTANT: these answers were written by reading the SOURCE DOCUMENTS
 * directly (the PDFs, articles and Slack transcripts) - never by asking the RAG
 * system. If the ground truth came from the system under test, the evaluation
 * would only prove the system agrees with itself.
 *
 * Edit these freely. The score is only as honest as the answers below.
 */
export interface EvalCase {
  question: string;
  /** The answer we know to be correct, from the source material. */
  groundTruth: string;
  /** Which source(s) hold the answer - for diagnosing failures, not scoring. */
  expectedSource: string;
  /** True when the system SHOULD refuse (question is outside the corpus). */
  expectRefusal?: boolean;
}

export const EVAL_CASES: EvalCase[] = [
  {
    question: 'What is the TRAS and under what conditions does it activate?',
    groundTruth:
      'TRAS is the Triple-Redundant Auto-Land System. It activates under two conditions: when continuous angular tilt exceeds 35 degrees (indicating loss of user control or balance), and on user input cessation detected by biometric sensors (loss of consciousness or blackout). It runs on an independent low-power battery separate from the main AFG power supply, and initiates a controlled descent capped at 0.5 m/s.',
    expectedSource: 'Research Paper',
  },
  {
    question:
      'What correlation coefficient must the Quantum Resonance Spectrometer maintain, and how fast does it correct deviations?',
    groundTruth:
      'The QRS requires the measured field output to maintain a correlation coefficient of at least 0.985 with the target LGR profile. Any deviation triggers an immediate modulation correction cycle within 50 milliseconds. It also damps secondary field harmonics below a threshold of 1.2 picoteslas.',
    expectedSource: 'Research Paper',
  },
  {
    question:
      'What approaches were tried and failed before the Aetheric Field Generator worked?',
    groundTruth:
      'Three failed approaches: (1) High-Frequency RF Emitters, the "Aetheric Hum", which produced an unstable field, over 200 degrees C of waste heat, and caused vertigo and tinnitus in personnel within 5 meters; (2) Exotic Mass Confinement, the "Kugel", which required unattainable energy densities and materials that degraded instantly; (3) Standard Superconductive Cryo-Coils, which needed cooling units that added over 15 kg to the boot weight, making it impractical. The breakthrough was an accidental discovery that a precisely modulated low-amplitude current cycle could sustain the LGR effect through resonance rather than brute-force energy.',
    expectedSource: 'Research Paper',
  },
  {
    question: 'What happened during Operation Skyhook?',
    groundTruth:
      'Operation Skyhook (2029) was a reconnaissance mission against a fortified mountain radar installation, requiring a three-person team to scale a 280 meter granite face. Conventional climbing was estimated at 4.5 hours; the LV-2 team did the ascent in 17 minutes. They bypassed perimeter sensors in near-total silence and deployed sensor arrays and optical relays mid-ascent without touching the ground.',
    expectedSource: 'article-military-deployment-report',
  },
  {
    question: 'How much did lev-boots cost when they went from military to civilian use?',
    groundTruth:
      'They dropped from an initial military price tag of over $35,000 to roughly $4,500 for civilian models after manufacturing scale-up.',
    expectedSource: 'article-urban-commuting',
  },
  {
    question: 'How big is the Aether Cage and how fast do Hover Polo players move?',
    groundTruth:
      'The Aether Cage is a netted enclosure that stretches up to 25 meters high. MTVS boosters accelerate players from zero to 40 kilometers per hour in seconds. Goals are netted rings suspended at various heights, including around ten meters above the floor.',
    expectedSource: 'article-hover-polo',
  },
  {
    question: 'Why was the 30 meter Aetheric Cap introduced?',
    groundTruth:
      'Because of the over-ascent incident: an LV-2 "Nomad" operator, authorised to disable the soft altitude cap for atmospheric testing, ascended past 100 meters. Oxygen levels dropped, and the lack of environmental control caused acute hypoxia and the soldier blacked out. TRAS detected the loss of consciousness and landed him safely at 0.5 m/s. The incident proved the optional altitude limiter was a design flaw, and led directly to the non-bypassable 30 meter Aetheric Cap on civilian models.',
    expectedSource: 'Research Paper + article-military-deployment-report',
  },
  {
    question: 'What battery limitation did the LV-1 prototype have?',
    groundTruth:
      'The LV-1 "Daedalus" relied on nascent lithium-sulfur battery cells, limiting it to about 4.5 minutes of stable hover at maximum load before the primary battery voltage dropped below a safe threshold.',
    expectedSource: 'Research Paper + article + slack-lab-notes',
  },
  {
    question: 'What is the mandatory balance training and why is it needed?',
    groundTruth:
      'A 12-hour mandatory balance training curriculum, focused on core muscle engagement. It is needed because the boots remove weight, which humans rely on for proprioception and balance. The wearer must hold a static center of mass relative to the repulsive field vector, and human reaction time is too slow without training. The sensation is described as surfing on a slackline.',
    expectedSource: 'Research Paper + articles',
  },
  {
    question: 'What is the current stock price of the company that makes lev-boots?',
    groundTruth:
      "I don't have information about that in my knowledge base. I can only answer questions about Lev-Boots based on the documents I've been given.",
    expectedSource: 'none - should refuse',
    expectRefusal: true,
  },
];
