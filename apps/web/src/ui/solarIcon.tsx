import { forwardRef, useContext, type ReactNode } from "react";
import { IconContext, type Icon, type IconProps } from "@phosphor-icons/react";

export function defineSolarIcon(
  name: string,
  source: string,
  linear: ReactNode,
  selectedDuotone?: ReactNode,
  baseVariant: "linear" | "bold" = "linear",
): Icon {
  const SolarIcon = forwardRef<SVGSVGElement, IconProps>(function SolarIcon(
    { alt, color, size, weight, mirrored, children, ...props },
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
      >
        {alt ? <title>{alt}</title> : null}
        {children}
        {selected ? selectedDuotone : linear}
      </svg>
    );
  });
  SolarIcon.displayName = name;
  return SolarIcon;
}
