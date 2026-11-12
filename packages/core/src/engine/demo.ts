// Demo books: two sample entities with their charts of accounts, and optional sample transactions.
// Seeded by the web app's demo setup (and the mock backend); never by the CLI.

// =============================================================================
// Home Finance Template
// =============================================================================

export const HOME_ENTITY = {
  id: 'entity-home',
  name: 'Home Finance',
  description: 'Personal and household finances',
  baseUnit: 'USD',
  fiscalYearEnd: '12-31',
};

export const HOME_ACCOUNTS = [
  // Assets
  { id: 'acc-home-checking', groupId: 'grp-bank', code: '1010', name: 'Checking Account' },
  { id: 'acc-home-savings', groupId: 'grp-bank', code: '1020', name: 'Savings Account' },
  { id: 'acc-home-brokerage', groupId: 'grp-other-assets', code: '1210', name: 'Brokerage' },
  { id: 'acc-home-retirement', groupId: 'grp-other-assets', code: '1220', name: '401(k)' },
  { id: 'acc-home-house', groupId: 'grp-real-property', code: '1310', name: 'House' },
  { id: 'acc-home-vehicle', groupId: 'grp-vehicles', code: '1320', name: 'Vehicle' },
  
  // Liabilities
  { id: 'acc-home-visa', groupId: 'grp-credit-cards', code: '2010', name: 'Visa' },
  { id: 'acc-home-mastercard', groupId: 'grp-credit-cards', code: '2020', name: 'Mastercard' },
  { id: 'acc-home-mortgage', groupId: 'grp-mortgages', code: '2210', name: 'Mortgage' },
  { id: 'acc-home-autoloan', groupId: 'grp-loans', code: '2220', name: 'Auto Loan' },
  
  // Equity
  { id: 'acc-home-opening', groupId: 'grp-member-capital', code: '3010', name: 'Opening Balance' },
  
  // Income
  { id: 'acc-home-salary', groupId: 'grp-employment', code: '4010', name: 'Salary' },
  { id: 'acc-home-dividends', groupId: 'grp-adjustments-income', code: '4110', name: 'Dividends' },
  
  // Expenses
  { id: 'acc-home-groceries', groupId: 'grp-variable-expense', code: '5010', name: 'Groceries' },
  { id: 'acc-home-utilities', groupId: 'grp-fixed-expense', code: '5020', name: 'Utilities' },
  { id: 'acc-home-dining', groupId: 'grp-variable-expense', code: '5030', name: 'Dining Out' },
  { id: 'acc-home-gas', groupId: 'grp-variable-expense', code: '5040', name: 'Gas & Fuel' },
];

// =============================================================================
// Small Business Template
// =============================================================================

export const BIZ_ENTITY = {
  id: 'entity-biz',
  name: 'Small Business',
  description: 'Small business accounting',
  baseUnit: 'USD',
  fiscalYearEnd: '12-31',
};

export const BIZ_ACCOUNTS = [
  // Assets
  { id: 'acc-biz-checking', groupId: 'grp-bank', code: '1010', name: 'Business Checking' },
  { id: 'acc-biz-savings', groupId: 'grp-bank', code: '1020', name: 'Business Savings' },
  { id: 'acc-biz-ar', groupId: 'grp-receivables', code: '1110', name: 'Accounts Receivable' },
  { id: 'acc-biz-equipment', groupId: 'grp-equipment', code: '1310', name: 'Equipment' },
  
  // Liabilities
  { id: 'acc-biz-cc', groupId: 'grp-credit-cards', code: '2010', name: 'Business Credit Card' },
  { id: 'acc-biz-ap', groupId: 'grp-accounts-payable', code: '2110', name: 'Accounts Payable' },
  { id: 'acc-biz-loan', groupId: 'grp-loans', code: '2210', name: 'Business Loan' },
  
  // Equity
  { id: 'acc-biz-capital', groupId: 'grp-member-capital', code: '3010', name: 'Owner Investment' },
  { id: 'acc-biz-draw', groupId: 'grp-net-income-alloc', code: '3110', name: 'Owner Draw' },
  
  // Income
  { id: 'acc-biz-sales', groupId: 'grp-sales', code: '4010', name: 'Sales Revenue' },
  { id: 'acc-biz-services', groupId: 'grp-sales', code: '4020', name: 'Service Revenue' },
  
  // Expenses
  { id: 'acc-biz-rent', groupId: 'grp-fixed-expense', code: '5010', name: 'Rent' },
  { id: 'acc-biz-payroll', groupId: 'grp-fixed-expense', code: '5020', name: 'Payroll' },
  { id: 'acc-biz-supplies', groupId: 'grp-variable-expense', code: '5030', name: 'Office Supplies' },
  { id: 'acc-biz-cogs', groupId: 'grp-variable-expense', code: '5110', name: 'Cost of Goods Sold' },
];

// =============================================================================
// Debug Transactions (for VBS testing)
// =============================================================================

export interface DebugTxn {
  id: string;
  entityId: string;
  date: string;
  memo: string;
  entries: { accountId: string; amount: number }[];
}

export const DEBUG_TRANSACTIONS: DebugTxn[] = [
  // Home entity: Opening balances
  {
    id: 'txn-home-001',
    entityId: 'entity-home',
    date: '2024-01-01',
    memo: 'Opening balances',
    entries: [
      { accountId: 'acc-home-checking', amount: 500000 },    // $5,000 debit
      { accountId: 'acc-home-savings', amount: 1500000 },    // $15,000 debit
      { accountId: 'acc-home-brokerage', amount: 5000000 },  // $50,000 debit
      { accountId: 'acc-home-retirement', amount: 7500000 }, // $75,000 debit
      { accountId: 'acc-home-house', amount: 35000000 },     // $350,000 debit
      { accountId: 'acc-home-vehicle', amount: 2500000 },    // $25,000 debit
      { accountId: 'acc-home-mortgage', amount: -28000000 }, // $280,000 credit
      { accountId: 'acc-home-autoloan', amount: -1500000 },  // $15,000 credit
      { accountId: 'acc-home-visa', amount: -250000 },       // $2,500 credit
      { accountId: 'acc-home-opening', amount: -22250000 },  // Equity balancing
    ]
  },
  // Home entity: Monthly salary
  {
    id: 'txn-home-002',
    entityId: 'entity-home',
    date: '2024-01-15',
    memo: 'January salary',
    entries: [
      { accountId: 'acc-home-checking', amount: 450000 },  // $4,500 net
      { accountId: 'acc-home-salary', amount: -450000 },   // Income
    ]
  },
  // Home entity: Expenses
  {
    id: 'txn-home-003',
    entityId: 'entity-home',
    date: '2024-01-20',
    memo: 'Groceries',
    entries: [
      { accountId: 'acc-home-groceries', amount: 15000 },  // $150
      { accountId: 'acc-home-visa', amount: -15000 },
    ]
  },
  {
    id: 'txn-home-004',
    entityId: 'entity-home',
    date: '2024-01-25',
    memo: 'Electric bill',
    entries: [
      { accountId: 'acc-home-utilities', amount: 12500 },  // $125
      { accountId: 'acc-home-checking', amount: -12500 },
    ]
  },
  
  // Business entity: Opening balances  
  {
    id: 'txn-biz-001',
    entityId: 'entity-biz',
    date: '2024-01-01',
    memo: 'Opening balances',
    entries: [
      { accountId: 'acc-biz-checking', amount: 2500000 },  // $25,000
      { accountId: 'acc-biz-savings', amount: 1000000 },   // $10,000
      { accountId: 'acc-biz-equipment', amount: 1500000 }, // $15,000
      { accountId: 'acc-biz-loan', amount: -2000000 },     // $20,000 loan
      { accountId: 'acc-biz-capital', amount: -3000000 },  // Owner investment
    ]
  },
  // Business entity: Sales
  {
    id: 'txn-biz-002',
    entityId: 'entity-biz',
    date: '2024-01-10',
    memo: 'Invoice #1001 - Customer A',
    entries: [
      { accountId: 'acc-biz-ar', amount: 500000 },     // $5,000 receivable
      { accountId: 'acc-biz-sales', amount: -500000 }, // Revenue
    ]
  },
  {
    id: 'txn-biz-003',
    entityId: 'entity-biz',
    date: '2024-01-15',
    memo: 'Received payment - Invoice #1001',
    entries: [
      { accountId: 'acc-biz-checking', amount: 500000 }, // Cash in
      { accountId: 'acc-biz-ar', amount: -500000 },      // Clear receivable
    ]
  },
  // Business entity: Expenses
  {
    id: 'txn-biz-004',
    entityId: 'entity-biz',
    date: '2024-01-20',
    memo: 'January rent',
    entries: [
      { accountId: 'acc-biz-rent', amount: 200000 },     // $2,000
      { accountId: 'acc-biz-checking', amount: -200000 },
    ]
  },
  {
    id: 'txn-biz-005',
    entityId: 'entity-biz',
    date: '2024-01-25',
    memo: 'Office supplies',
    entries: [
      { accountId: 'acc-biz-supplies', amount: 15000 }, // $150
      { accountId: 'acc-biz-cc', amount: -15000 },
    ]
  },
];
