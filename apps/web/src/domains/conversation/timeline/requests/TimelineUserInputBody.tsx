import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ProviderUserInputAnswers } from "@exodus/contracts/execution";
import type { RuntimeRequestId } from "@exodus/contracts/protocol/identity";

import { RuntimeUserInputForm } from "./RuntimeUserInputForm";

export { RuntimeUserInputForm };

type UserInputTurnItem = Extract<
  TimelineWindowItem["item"],
  { readonly type: "user_input_request" }
>;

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
