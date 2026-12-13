import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";

interface SearchInputProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly ariaLabel: string;
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
}: SearchInputProps) {
  return (
    <div className="relative w-full">
      <Icon
        name="Search"
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/75"
      />
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="pl-8 pr-8"
      />
      {value.length > 0 ? (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={() => onChange("")}
          className="absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
        >
          <Icon name="X" className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
