import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';

const prisma = new PrismaClient();

async function main() {
  const secret = process.env.JWT_ACCESS_SECRET;

  if (!secret) {
    throw new Error('JWT_ACCESS_SECRET is missing from .env');
  }

  const user = await prisma.user.findUnique({
    where: { email: 'load-test-guest@rehletna.local' },
    select: { id: true, email: true, role: true },
  });

  if (!user) {
    throw new Error('Load-test guest was not found');
  }

  const jwt = new JwtService({ secret });

  const token = await jwt.signAsync(
    { sub: user.id, email: user.email, role: user.role },
    { expiresIn: '15m' },
  );

  console.log(token);
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());