import { diagnose } from './diagnose-auth.mjs'

process.exitCode = await diagnose()
