import { existsSync } from 'node:fs'

const { CI, HUSKY, NODE_ENV, npm_config_production } = process.env
const production = NODE_ENV === 'production' || npm_config_production === 'true'

if (!production && CI !== 'true' && HUSKY !== '0' && existsSync('.git')) {
  const { default: install } = await import('husky')
  const error = install()
  if (error) throw new Error(error)
}
