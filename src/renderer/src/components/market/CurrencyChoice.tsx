import { useId } from "react";
import { parseUsdc } from "../../../../vendor/agenc-wallet/format.js";
import { MarketSelect } from "./parts.js";

export function CurrencyChoice({
  enabled,
  usdc,
  disabled,
  onChange,
}: {
  enabled?: boolean;
  usdc: boolean;
  disabled: boolean;
  onChange: (usdc: boolean) => void;
}) {
  if (!enabled && !usdc) return null;
  return (
    <MarketSelect
      ariaLabel="Currency"
      value={usdc ? "USDC" : "SOL"}
      disabled={disabled}
      options={[
        { value: "SOL", label: "SOL" },
        { value: "USDC", label: "USDC" },
      ]}
      onChange={(value) => onChange(value === "USDC")}
    />
  );
}

export function UsdcInput({
  label,
  value,
  disabled,
  onChange,
  transfer = false,
  price = false,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  transfer?: boolean;
  price?: boolean;
}) {
  const problem = useId();
  const invalid = !!value && !parseUsdc(value);
  return (
    <span className="market-field">
      {transfer && <span>{label}</span>}
      {price && <span>Price in USDC</span>}
      <input
        className="market-text"
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? problem : undefined}
        inputMode="decimal"
        maxLength={21}
        placeholder="1.00 USDC"
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {invalid && <small id={problem}>Enter a positive amount with up to six decimal places.</small>}
      <small>Fees and rent use SOL.</small>
    </span>
  );
}
