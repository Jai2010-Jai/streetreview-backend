import { User } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import crypto from 'crypto';
import prisma from '../../lib/prisma';
import { AppError } from '../../lib/errors';

const JWT_SECRET = process.env.JWT_SECRET || 'fallback_secret_do_not_use_in_prod';
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'fallback_refresh_secret_do_not_use_in_prod';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'your_google_client_id';

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

export class AuthService {
  static async signup(data: any) {
    const existingUser = await prisma.user.findUnique({ where: { email: data.email } });
    if (existingUser) {
      throw new AppError('Email already in use', 400);
    }

    const passwordHash = await bcrypt.hash(data.password, 10);
    const user = await prisma.user.create({
      data: {
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email,
        passwordHash,
      },
    });

    return this.generateTokens(user);
  }

  static async login(data: any) {
    const user = await prisma.user.findUnique({ where: { email: data.email } });
    if (!user || !user.passwordHash) {
      throw new AppError('Invalid email or password', 401);
    }

    const isValid = await bcrypt.compare(data.password, user.passwordHash);
    if (!isValid) {
      throw new AppError('Invalid email or password', 401);
    }

    return this.generateTokens(user);
  }

  static async googleAuth(token: string) {
    try {
      const ticket = await googleClient.verifyIdToken({
        idToken: token,
        audience: GOOGLE_CLIENT_ID,
      });
      const payload = ticket.getPayload();
      
      if (!payload || !payload.email) {
        throw new AppError('Invalid Google token', 401);
      }

      let user = await prisma.user.findUnique({ where: { email: payload.email } });

      if (!user) {
        user = await prisma.user.create({
          data: {
            email: payload.email,
            firstName: payload.given_name || '',
            lastName: payload.family_name || '',
            profilePicture: payload.picture,
            googleId: payload.sub,
            emailVerified: payload.email_verified || false,
          },
        });
      } else if (!user.googleId) {
        // Link account if they previously signed up with password
        user = await prisma.user.update({
          where: { id: user.id },
          data: {
            googleId: payload.sub,
            profilePicture: user.profilePicture || payload.picture,
            emailVerified: user.emailVerified || payload.email_verified,
          }
        });
      }

      return this.generateTokens(user);
    } catch (error: any) {
      throw new AppError('Google authentication failed', 401);
    }
  }

  static async refresh(refreshToken: string) {
    try {
      const decoded = jwt.verify(refreshToken, JWT_REFRESH_SECRET) as any;
      const hashedToken = this.hashToken(refreshToken);

      const savedToken = await prisma.refreshToken.findFirst({
        where: {
          userId: decoded.id,
          hashedToken,
          revoked: false,
        },
      });

      if (!savedToken) {
        throw new Error('Token revoked or not found');
      }

      const user = await prisma.user.findUnique({ where: { id: decoded.id } });
      if (!user) throw new Error('User not found');

      // Revoke the old refresh token (refresh token rotation)
      await prisma.refreshToken.update({
        where: { id: savedToken.id },
        data: { revoked: true },
      });

      return this.generateTokens(user);
    } catch (error) {
      throw new AppError('Invalid refresh token', 401);
    }
  }

  static async logout(userId: string, refreshToken?: string) {
    if (refreshToken) {
      const hashedToken = this.hashToken(refreshToken);
      await prisma.refreshToken.updateMany({
        where: {
          userId,
          hashedToken,
        },
        data: { revoked: true },
      });
    } else {
      // Revoke all if specific token not provided
      await prisma.refreshToken.updateMany({
        where: { userId },
        data: { revoked: true },
      });
    }
  }

  static async forgotPassword(email: string) {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      // Do not reveal if user exists or not
      return;
    }
    
    const resetToken = jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: '15m' });
    console.log(`\n======================================================`);
    console.log(`[MOCK EMAIL] Password Reset requested for ${email}`);
    console.log(`[MOCK EMAIL] Reset Link: http://localhost:3000/reset-password?token=${resetToken}`);
    console.log(`======================================================\n`);
  }

  static async resetPassword(token: string, newPassword: string) {
    try {
      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const passwordHash = await bcrypt.hash(newPassword, 10);

      await prisma.user.update({
        where: { id: decoded.id },
        data: { passwordHash },
      });

      // Revoke all existing refresh tokens for security
      await prisma.refreshToken.updateMany({
        where: { userId: decoded.id },
        data: { revoked: true },
      });
    } catch (error) {
      throw new AppError('Invalid or expired reset token', 400);
    }
  }

  static async updateProfile(userId: string, data: any) {
    return prisma.user.update({
      where: { id: userId },
      data,
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        profilePicture: true,
      }
    });
  }

  static async deleteAccount(userId: string) {
    await prisma.user.delete({
      where: { id: userId }
    });
  }

  private static async generateTokens(user: User) {
    const accessToken = jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: '15m' });
    const refreshToken = jwt.sign({ id: user.id }, JWT_REFRESH_SECRET, { expiresIn: '7d' });

    const hashedToken = this.hashToken(refreshToken);
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        hashedToken,
      },
    });

    const { passwordHash, ...userWithoutPassword } = user;
    return { user: userWithoutPassword, accessToken, refreshToken };
  }

  private static hashToken(token: string) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }
}
