export const reportPath = "reports/Sales by region.md";
export const reportText = [
  "# Sales by region",
  '{% big_value metric="revenue" /%}',
  '{% dropdown id="market" data="sales.orders" value_column="region" /%}',
  [
    "```sql orders",
    "select region, sum(total) as revenue from sales.orders",
    "where region = {{ market | 'Seoul' }} group by region",
    "```",
  ].join("\n"),
  '{% bar_chart data="orders" x="region" y="revenue" /%}',
].join("\n\n");
