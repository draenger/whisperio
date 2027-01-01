import type { ComponentProps, ReactElement } from 'react'
import { CleanupPanel } from './CleanupPanel'
import { ContextTonePanel } from './ContextTonePanel'

/** Everything that an AI model does with a text that is there already: cleaning up, summaries, the tone. */
export function AiTextTab(props: ComponentProps<typeof CleanupPanel> & ComponentProps<typeof ContextTonePanel>): ReactElement {
  return (
    <>
      <CleanupPanel {...props} />
      <ContextTonePanel {...props} />
    </>
  )
}
