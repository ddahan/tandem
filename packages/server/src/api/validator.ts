// Request validation for the API's routes: Zod schemas, whose errors go through `onError` as a
// 400 with a readable message.
import { zValidator as baseValidator } from '@hono/zod-validator'
import type { z } from 'zod'
import { ValidationError } from '../vault/errors.ts'

type Target = 'json' | 'query' | 'param' | 'form'

export function zValidator<T extends z.ZodType, K extends Target>(target: K, schema: T) {
  return baseValidator(target, schema, (result) => {
    if (!result.success) {
      const issue = result.error.issues[0]
      throw new ValidationError(
        issue ? `${issue.path.join('.') || target}: ${issue.message}` : 'Invalid request',
      )
    }
  })
}
