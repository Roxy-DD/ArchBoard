import * as React from 'react';
import {ContextMenu as ContextMenuPrimitive} from 'radix-ui';

export const ContextMenu = ContextMenuPrimitive.Root;
export const ContextMenuTrigger = ContextMenuPrimitive.Trigger;
export const ContextMenuSeparator = React.forwardRef<
  React.ComponentRef<typeof ContextMenuPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Separator>
>(({className = '', ...props}, ref) => (
  <ContextMenuPrimitive.Separator
    ref={ref}
    className={`my-1 h-px bg-slate-200 dark:bg-slate-700/80 ${className}`}
    {...props}
  />
));
ContextMenuSeparator.displayName = 'ContextMenuSeparator';

export function ContextMenuContent({
  className = '',
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Content>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        className={`z-50 min-w-[200px] overflow-hidden rounded-lg border border-slate-300 bg-white/98 p-1 shadow-lg backdrop-blur-sm dark:border-slate-700 dark:bg-[#111a27]/98 ${className}`}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
}

export function ContextMenuLabel({
  className = '',
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Label>) {
  return (
    <ContextMenuPrimitive.Label
      className={`px-2 py-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 ${className}`}
      {...props}
    />
  );
}

export function ContextMenuItem({
  className = '',
  inset = false,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Item> & {inset?: boolean}) {
  return (
    <ContextMenuPrimitive.Item
      className={`relative flex cursor-pointer select-none items-center gap-2 rounded px-2.5 py-1.5 text-[12px] font-medium text-slate-800 outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-40 data-[highlighted]:bg-slate-100 data-[highlighted]:text-slate-950 dark:text-slate-200 dark:data-[highlighted]:bg-slate-800 dark:data-[highlighted]:text-white ${
        inset ? 'pl-7' : ''
      } ${className}`}
      {...props}
    />
  );
}
