-- Add 'eggetarian' to UserDiet enum to match Auth/Profile API contract
ALTER TYPE "UserDiet" ADD VALUE IF NOT EXISTS 'eggetarian';
