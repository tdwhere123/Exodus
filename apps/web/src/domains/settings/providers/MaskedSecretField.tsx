import { useGT } from "gt-react";

import { Eye, EyeSlash } from "~/ui/icons";
import { Input } from "~/ui/primitives/input";

export function MaskedSecretField({
  value,
  visible,
  ariaLabel,
  placeholder,
  onValueChange,
  onToggleVisible,
}: {
  readonly value: string;
  readonly visible: boolean;
  readonly ariaLabel?: string | undefined;
  readonly placeholder: string;
  readonly onValueChange: (value: string) => void;
  readonly onToggleVisible: () => void;
}) {
  const gt = useGT();
  return (
    <div data-slot="provider-key-field">
      <Input
        size="compact"
        font="mono"
        type={visible ? "text" : "password"}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onValueChange={onValueChange}
        aria-label={ariaLabel}
        placeholder={placeholder}
      />
      <button
        type="button"
        data-slot="provider-key-eye"
        aria-label={visible ? gt("Hide API key") : gt("Show API key")}
        onClick={onToggleVisible}
      >
        {visible ? (
          <EyeSlash size={13} weight="regular" aria-hidden="true" />
        ) : (
          <Eye size={13} weight="regular" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}
