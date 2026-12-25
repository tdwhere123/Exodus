import { forwardRef, useContext, type ReactNode } from "react";
import { IconContext, type IconProps } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";
import { mergeClasses } from "./mergeClasses";

const presentation = cva("", {
  variants: {
    tone: {
      current: "",
      muted: "text-(color:--ex-text-muted)",
      positive: "text-(color:--ex-diff-add)",
      secondary: "text-(color:--ex-text-muted)",
      faint: "text-(color:--ex-text-muted)/60",
    },
    emphasis: { subtle: "opacity-75", secondary: "opacity-80" },
    motion: {
      spin: "animate-spin",
      disclosure: "transition-transform",
      crispDisclosure: "transition-transform duration-(--ex-duration-micro) ease-(--ex-ease-crisp)",
    },
    glyphSize: { xs: "size-3", sm: "size-3.5", md: "size-4", lg: "size-5" },
  },
});

export function defineSolarIcon(
  name: string,
  source: string,
  linear: ReactNode,
  selectedDuotone?: ReactNode,
  baseVariant: "linear" | "bold" = "linear",
) {
  const SolarIcon = forwardRef<SVGSVGElement, IconProps & VariantProps<typeof presentation>>(
    function SolarIcon(
      { alt, color, size, weight, mirrored, children, tone, emphasis, motion, glyphSize, ...props },
      ref,
    ) {
      const {
        color: inheritedColor = "currentColor",
        size: inheritedSize,
        weight: inheritedWeight = "regular",
        mirrored: inheritedMirror = false,
        ...inheritedProps
      } = useContext(IconContext);
      const ink = color ?? inheritedColor;
      const scale = size ?? inheritedSize;
      const variant = weight ?? inheritedWeight;
      const selected = selectedDuotone != null && (variant === "fill" || variant === "duotone");

      return (
        <svg
          ref={ref}
          xmlns="http://www.w3.org/2000/svg"
          width={scale}
          height={scale}
          color={ink === "currentColor" ? undefined : ink}
          fill={ink}
          viewBox="0 0 24 24"
          transform={mirrored || inheritedMirror ? "scale(-1, 1)" : undefined}
          data-solar-icon={`${source}-${selected ? "bold-duotone" : baseVariant}`}
          {...inheritedProps}
          {...props}
          className={
            tone || emphasis || motion || glyphSize
              ? mergeClasses(
                  presentation({ tone, emphasis, motion, glyphSize }),
                  props.className ?? inheritedProps.className,
                )
              : (props.className ?? inheritedProps.className)
          }
        >
          {alt ? <title>{alt}</title> : null}
          {children}
          {selected ? selectedDuotone : linear}
        </svg>
      );
    },
  );
  SolarIcon.displayName = name;
  return SolarIcon;
}
