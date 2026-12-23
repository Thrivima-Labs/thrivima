/**
 * Single-choice dropdown on Radix Select (D-11): a field-styled trigger
 * (24, 28 or 32 px) and a raised listbox with 28 px rows, 16 px icons and a
 * check on the chosen option. Opens on click, Enter, Space and the arrow keys;
 * typing jumps to an option. The trigger takes Field wiring like Input does.
 */
import { phrase } from "../../i18n";
import * as RSelect from "@radix-ui/react-select";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { forwardRef, useState } from "react";
import { useBackCloses } from "../../shell/phone/back";
import type { IconComponent } from "../icons/types";
import { usePhone } from "../lib/media";
import { cx, ICON_STROKE } from "./cx";
import { useFieldControl } from "./Field";
import type { ControlSize } from "./Input";
import "./Select.css";

export interface SelectOption {
  value: string;
  label: string;
  icon?: IconComponent;
  disabled?: boolean;
}

export interface SelectProps {
  value: string | undefined;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  size?: ControlSize;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  required?: boolean;
  id?: string;
  name?: string;
  /** Styles the trigger. */
  className?: string;
  contentClassName?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

export const Select = /* @__PURE__ */ forwardRef<HTMLButtonElement, SelectProps>(function Select(
  {
    value, onValueChange, options, size = 28, placeholder = "Choose…", disabled, invalid, required, id, name, className, contentClassName,
    open, onOpenChange, "aria-label": ariaLabel, "aria-labelledby": labelledBy, "aria-describedby": describedBy,
  },
  ref,
) {
  // Written in English at the call site; shown in the interface language (i18n phrasebook, whole text only).
  options = options.map((o) => (typeof o.label === "string" ? { ...o, label: phrase(o.label) } : o));
  const f = useFieldControl({ id, describedBy, invalid, required, disabled });
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = open ?? ownOpen;
  const change = (o: boolean) => {
    setOwnOpen(o);
    onOpenChange?.(o);
  };
  // A phone's Back closes the list, not the dialog it is in.
  const phone = usePhone();
  useBackCloses(isOpen && phone, () => change(false));
  return (
    // An empty string shows the placeholder (Radix Select 2 treats "" as no value).
    <RSelect.Root value={value ?? ""} onValueChange={onValueChange} disabled={f.disabled} name={name} open={isOpen} onOpenChange={change}>
      <RSelect.Trigger
        ref={ref}
        id={f.id}
        className={cx("ui-select", `ui-select--${size}`, f.invalid && "is-invalid", className)}
        aria-label={ariaLabel}
        aria-labelledby={labelledBy}
        aria-describedby={f.describedBy}
        aria-invalid={f.invalid || undefined}
        aria-required={f.required || undefined}
      >
        <span className="ui-select-value">
          <RSelect.Value placeholder={<span className="ui-select-placeholder">{placeholder}</span>} />
        </span>
        <RSelect.Icon className="ui-select-chevron">
          <ChevronDown size={16} {...ICON_STROKE} />
        </RSelect.Icon>
      </RSelect.Trigger>
      <RSelect.Portal>
        <RSelect.Content className={cx("ui-select-content", contentClassName)} position="popper" side="bottom" align="start" sideOffset={4} collisionPadding={8}>
          <RSelect.ScrollUpButton className="ui-select-scroll">
            <ChevronUp size={14} {...ICON_STROKE} />
          </RSelect.ScrollUpButton>
          <RSelect.Viewport className="ui-select-viewport">
            {options.map((o) => (
              <RSelect.Item key={o.value} value={o.value} disabled={o.disabled} textValue={o.label} className="ui-select-item">
                <RSelect.ItemText>
                  <span className="ui-select-option">
                    {o.icon && <o.icon size={16} {...ICON_STROKE} />}
                    <span className="ui-select-option-label">{o.label}</span>
                  </span>
                </RSelect.ItemText>
                <RSelect.ItemIndicator className="ui-select-check">
                  <Check size={16} {...ICON_STROKE} />
                </RSelect.ItemIndicator>
              </RSelect.Item>
            ))}
          </RSelect.Viewport>
          <RSelect.ScrollDownButton className="ui-select-scroll">
            <ChevronDown size={14} {...ICON_STROKE} />
          </RSelect.ScrollDownButton>
        </RSelect.Content>
      </RSelect.Portal>
    </RSelect.Root>
  );
});
