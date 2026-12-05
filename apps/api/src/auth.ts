import { betterAuth } from 'better-auth'
import { jwt } from 'better-auth/plugins'
import { config, socialProviders } from './config'
import { db } from './db'

/**
 * Desktop sends `Origin` from `RIG_API_URL`, which may use localhost or
 * 127.0.0.1 while BETTER_AUTH_URL uses the other spelling. Both are the same
 * machine in a local install.
 */
function trustedOrigins(): string[] {
  const origins = new Set([config.baseURL, ...config.appOrigins])
  try {
    const url = new URL(config.baseURL)
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
      url.hostname = url.hostname === 'localhost' ? '127.0.0.1' : 'localhost'
      origins.add(url.origin)
    }
  } catch {
    // config.baseURL is validated by Better Auth itself.
  }
  return [...origins]
}

export const auth = betterAuth({
  appName: 'Rig',
  baseURL: config.baseURL,
  secret: config.secret,
  database: db,
  trustedOrigins: trustedOrigins(),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    autoSignIn: true,
  },
  socialProviders: {
    ...(socialProviders.google
      ? {
          google: {
            clientId: config.google.clientId!,
            clientSecret: config.google.clientSecret!,
          },
        }
      : {}),
    ...(socialProviders.github
      ? {
          github: {
            clientId: config.github.clientId!,
            clientSecret: config.github.clientSecret!,
          },
        }
      : {}),
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    cookieCache: {
      enabled: true,
      maxAge: 60 * 5,
    },
  },
  plugins: [
    // Desktop exchanges the long-lived session cookie for a short-lived access
    // token. Fifteen minutes is the ceiling: a leaked token stops working on
    // its own, and the desktop refreshes it from the cookie when needed.
    jwt({
      jwt: {
        // A number is treated as an absolute claim, so pass a duration string.
        expirationTime: '15m',
        // The default payload is just the user. Routes also read the session
        // id, so add the non-secret session fields. Never put `session.token`
        // here: the JWT is readable by the client and that token is the
        // long-lived refresh credential.
        definePayload: ({ user, session }) => ({
          user,
          session: {
            id: session.id,
            userId: session.userId,
            expiresAt: session.expiresAt,
          },
        }),
      },
    }),
  ],
})

export type Session = typeof auth.$Infer.Session

/** Admin access is granted by email; the list never leaves the server. */
export function isAdmin(session: Session | null): boolean {
  if (!session) return false
  return config.adminEmails.includes(session.user.email.toLowerCase())
}

/**
 * Makes sure the shared demo account exists. Its credentials are public on
 * purpose: the login form can fill them in for a quick look around.
 */
export async function ensureDemoAccount() {
  if (!config.demoAccess) return

  try {
    await auth.api.signUpEmail({
      body: {
        email: config.demo.email,
        password: config.demo.password,
        name: config.demo.name,
      },
    })
    console.info(`[auth] demo account created: ${config.demo.email}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/already exists/i.test(message)) return
    console.error('[auth] could not create the demo account', error)
  }
}
