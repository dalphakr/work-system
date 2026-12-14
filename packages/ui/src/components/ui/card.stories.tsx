import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./card";

const meta = {
  title: "Components/Card",
  component: Card,
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Sizes: Story = {
  render: () => (
    <div className="flex items-start gap-4">
      {(["default", "sm", "none"] as const).map((size) => (
        <Card key={size} size={size} className="w-80">
          <CardHeader>
            <CardTitle>Project A</CardTitle>
            <CardDescription>size = {size}</CardDescription>
          </CardHeader>
          <CardContent>PRA-001 is in progress.</CardContent>
          <CardFooter>
            <Button variant="outline" size="sm">
              Open
            </Button>
          </CardFooter>
        </Card>
      ))}
    </div>
  ),
};
