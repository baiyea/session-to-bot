import type { ComponentProps } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 transition-colors disabled:pointer-events-none',
  {
    variants: {
      variant: { default: '', outline: 'secondary', ghost: 'text-button', destructive: 'danger' },
    },
    defaultVariants: { variant: 'default' },
  },
);
export function Button({
  className,
  variant,
  asChild = false,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Component = asChild ? Slot : 'button';
  return (
    <Component data-slot="button" className={buttonVariants({ variant, className })} {...props} />
  );
}
