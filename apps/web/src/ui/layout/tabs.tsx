import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../cn";

function Tabs({ className, ...props }: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      className={cn("flex min-w-0 flex-col gap-2", className)}
      data-slot="tabs"
      {...props}
    />
  );
}

const tabsListVariants = cva("relative inline-flex items-center gap-1 select-none", {
  defaultVariants: {
    variant: "underline",
  },
  variants: {
    variant: {
      underline: "border-b border-(--ex-border) bg-transparent pb-px",
      pill: "w-fit rounded-(--ex-radius-row) border border-(--ex-border) bg-(--ex-surface-subtle) p-0.5",
    },
  },
});

function TabsList({
  className,
  variant = "underline",
  children,
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      className={cn(tabsListVariants({ variant }), className)}
      data-slot="tabs-list"
      data-variant={variant ?? "underline"}
      {...props}
    >
      {children}
    </TabsPrimitive.List>
  );
}

function TabsTab({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      className={cn(
        "relative z-10 inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-(--ex-radius-control) px-2.5 text-sm font-medium whitespace-nowrap text-(color:--ex-text-muted) outline-none transition-colors hover:text-(color:--ex-text) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) data-active:text-(color:--ex-text) data-disabled:pointer-events-none data-disabled:opacity-50",
        className,
      )}
      data-slot="tabs-tab"
      {...props}
    />
  );
}

function TabsIndicator({ className, ...props }: TabsPrimitive.Indicator.Props) {
  return (
    <TabsPrimitive.Indicator
      aria-hidden="true"
      className={cn("pointer-events-none z-0", className)}
      data-slot="tabs-indicator"
      {...props}
    />
  );
}

function TabsPanel({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      className={cn(
        "min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring)",
        className,
      )}
      data-slot="tabs-panel"
      {...props}
    />
  );
}

export {
  Tabs,
  TabsList,
  TabsTab,
  TabsTab as TabsTrigger,
  TabsIndicator,
  TabsPanel,
  TabsPanel as TabsContent,
  tabsListVariants,
};
