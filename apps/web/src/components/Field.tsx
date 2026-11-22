import type { InputHTMLAttributes, Ref } from 'react'

type Props = InputHTMLAttributes<HTMLInputElement> & {
  label: string
  inputRef?: Ref<HTMLInputElement>
}

/**
 * One labelled text control for every form. Keeps the label geometry and the
 * input padding/height in a single place, so fields never drift apart.
 */
export function Field({ label, inputRef, ...input }: Props) {
  return (
    <label className="field">
      <span>{label}</span>
      <input ref={inputRef} {...input} />
    </label>
  )
}
