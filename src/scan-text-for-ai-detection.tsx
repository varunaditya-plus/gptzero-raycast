import { Action, ActionPanel, Color, Detail, Form, Icon, List, Toast, getSelectedText, openExtensionPreferences, showToast, useNavigation } from "@raycast/api";
import { getProgressIcon, useForm } from "@raycast/utils";
import { useEffect, useState } from "react";
import { DocumentResult, SentenceResult, ScanMode, SessionExpiredError, countWords, ensureSessionFromPreferences, getAccountUsage, getScanWarnings, gptzeroDocumentUrl, languageName, scanText, usageAccessoryText } from "./lib/gptzero";

type ClassKey = "ai" | "mixed" | "human";
type ScanValues = { text: string };

const TINT: Record<ClassKey, string> = { ai: "#E5B92F", mixed: "#A8B89A", human: "#38966D" };
const LABEL: Record<ClassKey, string> = { ai: "AI", mixed: "Mixed", human: "Human" };

function toPercent(value: number | undefined): number {
  if (value == null || Number.isNaN(Number(value))) return 0;
  const n = Number(value);
  if (n > 1 && n <= 100) return Math.round(n);
  return Math.round(Math.min(1, Math.max(0, n)) * 100);
}

function predictedKey(doc: DocumentResult): ClassKey | null {
  const raw = `${doc.predicted_class || ""} ${doc.document_classification || ""}`.toLowerCase();
  if (raw.includes("mix")) return "mixed";
  if (raw.includes("ai")) return "ai";
  if (raw.includes("human")) return "human";
  return null;
}

function roundedPercents(doc: DocumentResult): { ai: number; mixed: number; human: number } {
  const p = doc.class_probabilities || {};
  const ai = toPercent(p.ai);
  const mixed = toPercent(p.mixed);
  const human = Math.max(0, 100 - ai - mixed);
  if (ai === 0 && mixed === 0 && p.human == null && p.ai == null) {
    const predicted = predictedKey(doc);
    if (predicted === "ai") return { ai: 100, mixed: 0, human: 0 };
    if (predicted === "mixed") return { ai: 0, mixed: 100, human: 0 };
    if (predicted === "human") return { ai: 0, mixed: 0, human: 100 };
  }
  return { ai, mixed, human };
}

function dominantClass(ai: number, mixed: number, human: number): ClassKey {
  if (human >= ai && human >= mixed) return "human";
  if (ai >= mixed) return "ai";
  return "mixed";
}

function classFromDocument(doc: DocumentResult, percents: { ai: number; mixed: number; human: number }): ClassKey {
  return predictedKey(doc) ?? dominantClass(percents.ai, percents.mixed, percents.human);
}

function scanTitle(mode: ScanMode): string {
  return mode === "basic" ? "Basic Scan" : "Advanced Scan";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function aiPercent(sentence: SentenceResult): number {
  if (sentence.class_probabilities?.ai != null) return toPercent(sentence.class_probabilities.ai);
  return toPercent(sentence.generated_prob);
}

function isAiSentence(sentence: SentenceResult): boolean {
  return sentence.highlight_sentence_for_ai === true || sentence.interpretability_designation === "ai" || aiPercent(sentence) >= 50;
}

function highlightSentences(document: DocumentResult): { ai: SentenceResult[]; human: SentenceResult[] } {
  const ai: SentenceResult[] = [];
  const human: SentenceResult[] = [];
  for (const raw of document.sentences || []) {
    const sentence = raw.sentence.replace(/\n+/g, " ").trim();
    if (!sentence) continue;
    const cleaned = { ...raw, sentence };
    (isAiSentence(cleaned) ? ai : human).push(cleaned);
  }
  return { ai: ai.sort((a, b) => aiPercent(b) - aiPercent(a)).slice(0, 5), human: human.sort((a, b) => aiPercent(a) - aiPercent(b)).slice(0, 5) };
}

function confidenceCopy(doc: DocumentResult, winner: ClassKey): string {
  if (doc.result_message) return doc.result_message;
  const category = (doc.confidence_category || "medium").toLowerCase();
  const adverb = category === "high" ? "highly" : category === "low" ? "somewhat" : "moderately";
  return `We are ${adverb} confident this text is entirely ${LABEL[winner].toLowerCase()}.`;
}

function confidenceLabel(doc: DocumentResult): string {
  const category = (doc.confidence_category || "").toLowerCase();
  if (category === "high") return "High";
  if (category === "medium") return "Medium";
  if (category === "low") return "Low";
  return doc.confidence_category || "?";
}

function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_[\]])/g, "\\$1").replace(/^([>#])/gm, "\\$1");
}

function verdictMarkdown(doc: DocumentResult, winner: ClassKey): string {
  const label = LABEL[winner].toLowerCase();
  const message = confidenceCopy(doc, winner)
    .replace(/(highly|moderately|somewhat) confident/gi, "**$&**")
    .replace(new RegExp(`\\b(${label})\\b`, "i"), "**$1**");
  return `${message}${doc.result_sub_message ? `\n\n_${doc.result_sub_message}_` : ""}`;
}

function sentencesMarkdown(sentences: SentenceResult[]): string {
  return sentences.map((sentence) => `This sentence is **${aiPercent(sentence)}% AI**\n\n\`${escapeMarkdown(sentence.sentence)}\``).join("\n\n");
}

function resultSummary(title: string, copy: string, ai: number, mixed: number, human: number): string {
  return `${title}\n${copy}\nAI ${ai}% · Mixed ${mixed}% · Human ${human}%`;
}

function ResultsView({ text, document, mode }: { text: string; document: DocumentResult; mode: ScanMode }) {
  const { ai, mixed, human } = roundedPercents(document);
  const winner = classFromDocument(document, { ai, mixed, human });
  const resultIcon = getProgressIcon({ ai, mixed, human }[winner] / 100, TINT[winner]);
  const highlights = highlightSentences(document);
  const warnings = getScanWarnings(document, text);
  const title = scanTitle(mode);
  const copy = confidenceCopy(document, winner);
  const scanUrl = gptzeroDocumentUrl(document, mode);
  const actions = (
    <ActionPanel>
      <Action.CopyToClipboard title="Copy Result Summary" content={resultSummary(title, copy, ai, mixed, human)} />
      <Action.CopyToClipboard title="Copy Scanned Text" content={text} />
      <Action.OpenInBrowser title="Open in GPTZero" url={scanUrl} />
    </ActionPanel>
  );

  const overviewDetail = (
    <List.Item.Detail
      markdown={verdictMarkdown(document, winner)}
      metadata={
        <List.Item.Detail.Metadata>
          <List.Item.Detail.Metadata.Label title="Result" text={LABEL[winner]} icon={resultIcon} />
          <List.Item.Detail.Metadata.TagList title="Chance this entire text is...">
            <List.Item.Detail.Metadata.TagList.Item text={`AI ${ai}%`} color="#E5B92F" />
            <List.Item.Detail.Metadata.TagList.Item text={`Mixed ${mixed}%`} color="#A8B89A" />
            <List.Item.Detail.Metadata.TagList.Item text={`Human ${human}%`} color="#38966D" />
          </List.Item.Detail.Metadata.TagList>
          <List.Item.Detail.Metadata.Separator />
          <List.Item.Detail.Metadata.Label title="Scan" text={title} />
          <List.Item.Detail.Metadata.Label title="Confidence" text={confidenceLabel(document)} />
          <List.Item.Detail.Metadata.Label title="Language" text={languageName(document.language)} />
        </List.Item.Detail.Metadata>
      }
    />
  );

  return (
    <List isShowingDetail filtering navigationTitle={title} searchBarPlaceholder="Filter Results">
      <List.Item title={title} icon={resultIcon} keywords={["overview", "result", "scan", LABEL[winner]]} detail={overviewDetail} actions={actions} />
      {warnings.length > 0 ? (
        <List.Item
          title="Warnings"
          icon={{ source: Icon.Warning, tintColor: Color.Yellow }}
          keywords={warnings.map((warning) => warning.title)}
          detail={
            <List.Item.Detail
              metadata={
                <List.Item.Detail.Metadata>
                  {warnings.map((warning) => (
                    <List.Item.Detail.Metadata.Label key={warning.title} title={warning.description} text={warning.title} icon={{ source: Icon.Warning, tintColor: warning.level === "error" ? Color.Red : Color.Yellow }} />
                  ))}
                </List.Item.Detail.Metadata>
              }
            />
          }
          actions={actions}
        />
      ) : null}
      {highlights.ai.length > 0 ? <List.Item title="Most AI" icon={{ source: Icon.Stars, tintColor: "#E5B92F" }} keywords={["ai", "generated", "sentences"]} detail={<List.Item.Detail markdown={sentencesMarkdown(highlights.ai)} />} actions={actions} /> : null}
      {highlights.human.length > 0 ? <List.Item title="Most Human" icon={{ source: Icon.Person, tintColor: "#38966D" }} keywords={["human", "sentences"]} detail={<List.Item.Detail markdown={sentencesMarkdown(highlights.human)} />} actions={actions} /> : null}
      <List.Item title="Scanned Text" icon={Icon.Document} keywords={["input", "original", "text"]} detail={<List.Item.Detail markdown={escapeMarkdown(text.trim()) || "_No text._"} />} actions={actions} />
    </List>
  );
}

function ScanForm({ isSubmitting, onSubmit }: { isSubmitting: boolean; onSubmit: (values: ScanValues) => Promise<void> }) {
  const [usageText, setUsageText] = useState<string>();
  const { handleSubmit, itemProps, values, setValue } = useForm<ScanValues>({
    onSubmit,
    validation: {
      text: (value) => {
        const length = value?.trim().length ?? 0;
        if (length < 250) return `At least 250 characters (${length} now)`;
      },
    },
  });

  useEffect(() => {
    let cancelled = false;
    getSelectedText()
      .then((selected) => {
        if (cancelled || !selected.trim()) return;
        setValue("text", (current) => current || selected);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [setValue]);

  useEffect(() => {
    if (isSubmitting) return;
    let cancelled = false;
    getAccountUsage()
      .then((usage) => {
        if (cancelled || !usage) return;
        setUsageText(usageAccessoryText(usage));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isSubmitting]);

  const text = values.text ?? "";

  return (
    <Form isLoading={isSubmitting} searchBarAccessory={usageText ? <Form.LinkAccessory target="https://app.gptzero.me" text={usageText} /> : undefined} actions={
        <ActionPanel>
          <ActionPanel.Section>
            <Action.SubmitForm title="Scan Text" icon={Icon.MagnifyingGlass} onSubmit={handleSubmit} />
          </ActionPanel.Section>
          <ActionPanel.Section>
            <Action title="Open Extension Settings" icon={Icon.Gear} onAction={openExtensionPreferences} />
            <Action.OpenInBrowser title="Open GPTZero Dashboard" url="https://app.gptzero.me" />
          </ActionPanel.Section>
        </ActionPanel>
      }
    >
      <Form.TextArea title="Text" placeholder={`Paste at least 250 characters`} info="Uses Advanced when available, otherwise Basic." autoFocus {...itemProps.text} />
      <Form.Description title="Length" text={`${text.length} characters · ${countWords(text)} words`} />
    </Form>
  );
}

export default function Command() {
  const { push } = useNavigation();
  const [isReady, setIsReady] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        await ensureSessionFromPreferences();
        setIsReady(true);
      } catch (error) {
        setSetupError(errorMessage(error));
      }
    })();
  }, []);

  async function handleScan(values: ScanValues) {
    const document = values.text.trim();
    setIsSubmitting(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Scanning with GPTZero..." });
    try {
      const { document: result, mode } = await scanText(document);
      toast.style = Toast.Style.Success;
      toast.title = `${scanTitle(mode)} Complete`;
      toast.message = result.result_message || result.predicted_class || "Done";
      push(<ResultsView text={document} document={result} mode={mode} />);
    } catch (error) {
      toast.style = Toast.Style.Failure;
      if (error instanceof SessionExpiredError) {
        toast.title = "Session Expired";
        toast.message = "Paste a fresh GPTZero session JSON.";
        toast.primaryAction = { title: "Open Extension Settings", onAction: openExtensionPreferences };
      } else {
        toast.title = "Scan Failed";
        toast.message = errorMessage(error);
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  if (setupError) {
    return (
      <Detail markdown={`**Couldn't sign in to GPTZero.** GPTZero rejected this session.\n\nPlease go into extension settings and update the Session JSON with a fresh one.`} actions={
          <ActionPanel>
            <Action title="Open Extension Settings" icon={Icon.Gear} onAction={openExtensionPreferences} />
          </ActionPanel>
        }
      />
    );
  }

  if (!isReady) return <Form isLoading />;

  return <ScanForm isSubmitting={isSubmitting} onSubmit={handleScan} />;
}
