import { z } from "zod";

const password = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(72, "Password must be at most 72 characters");

export const timezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "Unknown timezone");

// Anyone can sign up. An invite code is optional and adds them to that cohort straight away;
// a wrong code is an error. With no code they get an account and can apply to a cohort later.
export const signupSchema = z.object({
  inviteCode: z.string().trim().min(1).optional(),
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password,
  country: z.string().trim().min(2, "Country is required").max(80),
  timezone: timezoneSchema.optional(),
});

export const profileSchema = z.object({
  timezone: timezoneSchema.optional(),
  country: z.string().trim().min(2).max(80).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(1).max(200),
});

export const joinSchema = z.object({ inviteCode: z.string().trim().min(1) });

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: password,
});

export const changeEmailSchema = z.object({
  currentPassword: z.string().min(1),
  newEmail: z.string().trim().toLowerCase().pipe(z.email()),
});
