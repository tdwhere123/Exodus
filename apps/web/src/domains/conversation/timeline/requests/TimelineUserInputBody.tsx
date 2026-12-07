import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  seedUserInputDraftAnswers,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@exodus/client-runtime/execution";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ProviderUserInputAnswers } from "@exodus/contracts/execution";
import type { RuntimeRequestId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId, useRef, useState } from "react";

import { Spinner } from "~/ui/layout/spinner";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";

type UserInputTurnItem = Extract<
  TimelineWindowItem["item"],
  { readonly type: "user_input_request" }
>;

type SubmissionStatus = "idle" | "submitting" | "committed" | "error";

export interface TimelineUserInputBodyProps {
  readonly row: TimelineWindowItem;
  readonly item: UserInputTurnItem;
  readonly heading: string;
  readonly onRespondUserInput:
    | ((input: {
        readonly item: TimelineWindowItem;
        readonly requestId: RuntimeRequestId;
        readonly answers: ProviderUserInputAnswers;
      }) => Promise<boolean> | boolean | void)
    | undefined;
}

async function runUserInputSubmission(
  action: () => Promise<boolean> | boolean | void,
): Promise<"committed" | "error"> {
  try {
    const accepted = await action();
    return accepted === false ? "error" : "committed";
  } catch {
    return "error";
  }
}

function findNextUnansweredQuestionIndex(
  questions: UserInputTurnItem["questions"],
  currentIndex: number,
  drafts: Record<string, PendingUserInputDraftAnswer>,
): number | null {
  for (let offset = 1; offset < questions.length; offset += 1) {
    const candidateIndex = (currentIndex + offset) % questions.length;
    const candidate = questions[candidateIndex];
    if (candidate && buildPendingUserInputAnswers([candidate], drafts) === null) {
      return candidateIndex;
    }
  }
  return null;
}

export function TimelineUserInputBody({
  row,
  item,
  heading,
  onRespondUserInput,
}: TimelineUserInputBodyProps) {
  return (
    <RuntimeUserInputForm
      item={item}
      heading={heading}
      onSubmitAnswers={
        onRespondUserInput
          ? (answers) => onRespondUserInput({ item: row, requestId: item.requestId, answers })
          : undefined
      }
    />
  );
}

/** Shared question widgets and one atomic submission for timeline and Worker requests. */
export function RuntimeUserInputForm({
  item,
  heading,
  onSubmitAnswers,
  requireNonBlankAnswer = false,
}: {
  readonly item: Pick<UserInputTurnItem, "questions" | "title">;
  readonly heading: string;
  readonly onSubmitAnswers:
    | ((answers: ProviderUserInputAnswers) => Promise<boolean> | boolean | void)
    | undefined;
  readonly requireNonBlankAnswer?: boolean;
}) {
  const gt = useGT();
  const formId = useId();
  const reducedMotion = useReducedMotion() === true;
  const [status, setStatus] = useState<SubmissionStatus>("idle");
  const [activeIndex, setActiveIndex] = useState(0);
  const [stepDirection, setStepDirection] = useState<1 | -1>(1);
  const [expandedCustomByQuestionId, setExpandedCustomByQuestionId] = useState<
    Record<string, boolean>
  >({});
  const submittingRef = useRef(false);
  const [drafts, setDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>(() =>
    seedUserInputDraftAnswers<PendingUserInputDraftAnswer>(item.questions, {}),
  );

  const isBusy = status === "submitting" || status === "committed";
  const disabled = !onSubmitAnswers || isBusy;
  const answers = buildPendingUserInputAnswers(item.questions, drafts);
  const canSubmit =
    answers !== null &&
    (!requireNonBlankAnswer ||
      Object.values(answers).some((answer) =>
        typeof answer === "string"
          ? answer.trim().length > 0
          : answer.some((value) => value.trim().length > 0),
      ));
  const questionCount = item.questions.length;
  const isMultiQuestion = questionCount > 1;
  const singleUntitledQuestion = questionCount === 1 && !item.title;
  const safeIndex = Math.min(activeIndex, Math.max(0, questionCount - 1));
  const activeQuestion = item.questions[safeIndex];

  const goToQuestion = (nextIndex: number) => {
    const clamped = Math.max(0, Math.min(questionCount - 1, nextIndex));
    if (clamped === safeIndex) return;
    setStepDirection(clamped > safeIndex ? 1 : -1);
    setActiveIndex(clamped);
  };

  const handleSubmit = async () => {
    if (disabled || !canSubmit || answers === null || submittingRef.current || !onSubmitAnswers)
      return;
    submittingRef.current = true;
    setStatus("submitting");
    const nextStatus = await runUserInputSubmission(() => onSubmitAnswers(answers));
    setStatus(nextStatus);
    submittingRef.current = false;
  };

  if (!onSubmitAnswers) {
    return (
      <>
        <header data-slot="timeline-runtime-request-header">
          <span data-slot="timeline-runtime-request-title">{heading}</span>
        </header>
        {!singleUntitledQuestion ? (
          <div data-slot="timeline-runtime-request-summary">
            {item.questions.map((question) => (
              <p key={question.id} data-slot="timeline-runtime-request-reason">
                {question.question}
              </p>
            ))}
          </div>
        ) : null}
      </>
    );
  }

  return (
    <>
      {isMultiQuestion || !singleUntitledQuestion ? (
        <header
          data-slot="timeline-runtime-request-header"
          data-paginated={isMultiQuestion ? "true" : undefined}
        >
          {item.title ? (
            <span data-slot="timeline-runtime-request-title">{item.title}</span>
          ) : isMultiQuestion ? (
            <span data-slot="timeline-runtime-step-counter" data-ex-tabular="">
              {`${safeIndex + 1} / ${questionCount}`}
            </span>
          ) : (
            <span data-slot="timeline-runtime-request-title">{heading}</span>
          )}

          {isMultiQuestion ? (
            <div data-slot="timeline-runtime-stepper">
              {item.title ? (
                <span data-slot="timeline-runtime-step-counter" data-ex-tabular="">
                  {`${safeIndex + 1} / ${questionCount}`}
                </span>
              ) : null}
              <div data-slot="timeline-runtime-step-dots" role="group" aria-label={gt("Questions")}>
                {item.questions.map((question, idx) => {
                  const isAnswered = buildPendingUserInputAnswers([question], drafts) !== null;
                  return (
                    <button
                      key={question.id}
                      type="button"
                      data-slot="timeline-runtime-step-dot"
                      data-active={idx === safeIndex ? "true" : undefined}
                      data-answered={isAnswered ? "true" : undefined}
                      aria-label={gt("Question {index} of {total}", {
                        index: idx + 1,
                        total: questionCount,
                      })}
                      aria-current={idx === safeIndex ? "step" : undefined}
                      disabled={disabled}
                      onClick={() => goToQuestion(idx)}
                    />
                  );
                })}
              </div>
              <div data-slot="timeline-runtime-step-nav">
                <button
                  type="button"
                  data-slot="timeline-runtime-step-btn"
                  aria-label={gt("Previous question")}
                  disabled={disabled || safeIndex === 0}
                  onClick={() => goToQuestion(safeIndex - 1)}
                >
                  ←
                </button>
                <button
                  type="button"
                  data-slot="timeline-runtime-step-btn"
                  aria-label={gt("Next question")}
                  disabled={disabled || safeIndex >= questionCount - 1}
                  onClick={() => goToQuestion(safeIndex + 1)}
                >
                  →
                </button>
              </div>
            </div>
          ) : null}
        </header>
      ) : null}

      <form
        data-slot="timeline-runtime-request-form"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        {activeQuestion ? (
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={activeQuestion.id}
              data-slot="timeline-runtime-question-stage"
              initial={reducedMotion ? false : { opacity: 0, x: stepDirection * 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: stepDirection * -10 }}
              transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
            >
              <QuestionFieldset
                formId={formId}
                question={activeQuestion}
                heading={item.title ?? ""}
                draft={drafts[activeQuestion.id]}
                disabled={disabled}
                customExpanded={expandedCustomByQuestionId[activeQuestion.id] === true}
                onExpandCustom={() =>
                  setExpandedCustomByQuestionId((previous) => ({
                    ...previous,
                    [activeQuestion.id]: true,
                  }))
                }
                onSelectOption={(value) => {
                  const nextDraft = togglePendingUserInputOptionSelection(
                    activeQuestion,
                    drafts[activeQuestion.id],
                    value,
                  );
                  const nextDrafts = { ...drafts, [activeQuestion.id]: nextDraft };
                  setDrafts(nextDrafts);
                  if (status === "error") setStatus("idle");

                  if (
                    isMultiQuestion &&
                    !activeQuestion.multiSelect &&
                    safeIndex < questionCount - 1 &&
                    isPendingUserInputOptionSelected(activeQuestion, nextDraft, value)
                  ) {
                    const nextUnanswered = findNextUnansweredQuestionIndex(
                      item.questions,
                      safeIndex,
                      nextDrafts,
                    );
                    if (nextUnanswered !== null) {
                      goToQuestion(nextUnanswered);
                    }
                  }
                }}
                onChangeCustom={(value) => {
                  setDrafts({
                    ...drafts,
                    [activeQuestion.id]: setPendingUserInputCustomAnswer(
                      activeQuestion,
                      drafts[activeQuestion.id],
                      value,
                    ),
                  });
                  if (status === "error") setStatus("idle");
                }}
              />
            </motion.div>
          </AnimatePresence>
        ) : null}

        {status === "error" ? (
          <p data-slot="timeline-runtime-request-error" role="alert">
            <T>The response could not be confirmed.</T>
          </p>
        ) : null}

        <div data-slot="timeline-runtime-request-actions">
          <Button size="compact" variant="default" type="submit" disabled={disabled || !canSubmit}>
            {status === "submitting" ? <Spinner size="xs" /> : null}
            {status === "committed" ? <T>Submitted</T> : <T>Send answer</T>}
          </Button>
        </div>
      </form>
    </>
  );
}

function QuestionFieldset({
  formId,
  question,
  heading,
  draft,
  disabled,
  customExpanded,
  onExpandCustom,
  onSelectOption,
  onChangeCustom,
}: {
  readonly formId: string;
  readonly question: UserInputTurnItem["questions"][number];
  readonly heading: string;
  readonly draft: PendingUserInputDraftAnswer | undefined;
  readonly disabled: boolean;
  readonly customExpanded: boolean;
  readonly onExpandCustom: () => void;
  readonly onSelectOption: (value: string) => void;
  readonly onChangeCustom: (value: string) => void;
}) {
  const gt = useGT();
  const customText = draft?.customAnswer ?? "";
  const showEyebrow =
    question.header.trim().length > 0 &&
    question.header !== heading &&
    question.header !== question.question;
  const showCustomTextarea =
    question.options.length === 0 || customText.length > 0 || customExpanded;

  return (
    <fieldset disabled={disabled} data-slot="timeline-runtime-question">
      <legend>
        <span data-slot="timeline-runtime-question-head">
          <span data-slot="timeline-runtime-question-copy">
            <span>{question.question}</span>
            {showEyebrow ? (
              <span data-slot="timeline-runtime-question-eyebrow">{question.header}</span>
            ) : null}
          </span>
        </span>
      </legend>

      {question.options.length > 0 ? (
        <div data-slot="timeline-runtime-options">
          {question.options.map((option) => {
            const value = option.value ?? option.label;
            const selected = isPendingUserInputOptionSelected(question, draft, value);
            return (
              <label
                key={value}
                data-slot="timeline-runtime-option"
                data-selected={selected ? "true" : undefined}
                data-selection-mode={question.multiSelect ? "multiple" : "single"}
              >
                <input
                  className="sr-only"
                  type={question.multiSelect ? "checkbox" : "radio"}
                  name={`${formId}-${question.id}`}
                  checked={selected}
                  onChange={() => onSelectOption(value)}
                />
                <span data-slot="timeline-runtime-option-indicator" aria-hidden="true" />
                <span data-slot="timeline-runtime-option-copy">
                  <span data-slot="timeline-runtime-option-label">{option.label}</span>
                  {option.description ? (
                    <small data-slot="timeline-runtime-option-desc">{option.description}</small>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
      ) : null}

      {question.allowCustomAnswer !== false ? (
        showCustomTextarea ? (
          <Textarea
            aria-label={gt("Answer to {question}", { question: question.question })}
            placeholder={gt("Add details or a custom answer…")}
            rows={2}
            size="sm"
            value={customText}
            onChange={(event) => onChangeCustom(event.currentTarget.value)}
          />
        ) : (
          <button
            type="button"
            data-slot="timeline-runtime-custom-trigger"
            disabled={disabled}
            onClick={onExpandCustom}
          >
            <span aria-hidden="true">+</span>
            <span>
              <T>Other / custom answer…</T>
            </span>
          </button>
        )
      ) : null}
    </fieldset>
  );
}
