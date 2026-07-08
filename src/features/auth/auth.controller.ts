import { Request, Response, NextFunction } from 'express';
import { AuthService } from './auth.service';

const isProduction = process.env.NODE_ENV === 'production';

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: isProduction,
  sameSite: 'strict' as const,
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
};

export class AuthController {
  static async signup(req: Request, res: Response, next: NextFunction) {
    try {
      const { user, accessToken, refreshToken } = await AuthService.signup(req.body);
      res.cookie('refreshToken', refreshToken, COOKIE_OPTIONS);
      res.status(201).json({ user, accessToken });
    } catch (error) {
      next(error);
    }
  }

  static async login(req: Request, res: Response, next: NextFunction) {
    try {
      const { user, accessToken, refreshToken } = await AuthService.login(req.body);
      res.cookie('refreshToken', refreshToken, COOKIE_OPTIONS);
      res.json({ user, accessToken });
    } catch (error) {
      next(error);
    }
  }

  static async googleAuth(req: Request, res: Response, next: NextFunction) {
    try {
      const { user, accessToken, refreshToken } = await AuthService.googleAuth(req.body.token);
      res.cookie('refreshToken', refreshToken, COOKIE_OPTIONS);
      res.json({ user, accessToken });
    } catch (error) {
      next(error);
    }
  }

  static async refresh(req: Request, res: Response, next: NextFunction) {
    try {
      const token = req.cookies.refreshToken || req.body.refreshToken;
      if (!token) {
        res.status(401).json({ error: 'No refresh token' });
        return;
      }

      const { user, accessToken, refreshToken } = await AuthService.refresh(token);
      res.cookie('refreshToken', refreshToken, COOKIE_OPTIONS);
      res.json({ user, accessToken });
    } catch (error) {
      next(error);
    }
  }

  static async logout(req: Request, res: Response, next: NextFunction) {
    try {
      const token = req.cookies.refreshToken;
      if (req.user?.id) {
        await AuthService.logout(req.user.id, token);
      }
      res.clearCookie('refreshToken');
      res.status(200).json({ message: 'Logged out successfully' });
    } catch (error) {
      next(error);
    }
  }

  static async forgotPassword(req: Request, res: Response, next: NextFunction) {
    try {
      await AuthService.forgotPassword(req.body.email);
      res.json({ message: 'If that email exists, a password reset link has been sent.' });
    } catch (error) {
      next(error);
    }
  }

  static async resetPassword(req: Request, res: Response, next: NextFunction) {
    try {
      await AuthService.resetPassword(req.body.token, req.body.password);
      res.json({ message: 'Password has been reset successfully.' });
    } catch (error) {
      next(error);
    }
  }

  static async getMe(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({ user: req.user });
    } catch (error) {
      next(error);
    }
  }

  static async updateProfile(req: Request, res: Response, next: NextFunction) {
    try {
      const user = await AuthService.updateProfile(req.user.id, req.body);
      res.json({ user });
    } catch (error) {
      next(error);
    }
  }

  static async deleteAccount(req: Request, res: Response, next: NextFunction) {
    try {
      await AuthService.deleteAccount(req.user.id);
      res.clearCookie('refreshToken');
      res.json({ message: 'Account deleted successfully' });
    } catch (error) {
      next(error);
    }
  }
}
