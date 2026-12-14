# SecureQR – QR Payment Verification & Fraud Detection System

SecureQR is a QR-based payment verification and fraud detection platform designed for Indian merchants. It helps identify fake payment screenshots, duplicate transactions, expired QR codes, and suspicious payment activities through OCR-based verification and a rule-based fraud risk scoring engine.

## Overview

Digital payment screenshot fraud is a significant challenge for small merchants. Customers may present manipulated, reused, or fake payment confirmation screenshots to make payments appear successful.

SecureQR addresses this problem by combining unique, time-limited QR codes, transaction validation, OCR-based screenshot verification, and fraud risk assessment to help merchants identify suspicious activities.

## Features

SecureQR provides secure merchant authentication, unique QR code generation with time-based expiry, and a customer-friendly payment interface. It includes transaction tracking, OCR-based payment screenshot verification using Tesseract.js, and rule-based fraud detection to identify fake transaction IDs, duplicate payments, expired QR codes, and screenshot amount mismatches. The system also incorporates fraud risk scoring, duplicate screenshot detection, real-time fraud alerts, and a centralized monitoring dashboard for investigating suspicious activities. All payment amounts are displayed in Indian Rupees (₹).

## Application Preview

<!-- Add your application screenshots here -->

| Merchant Dashboard | QR Code Generation |
|---|---|
| <!-- Add dashboard screenshot --> | <!-- Add QR generation screenshot --> |

| Screenshot Verification | Fraud Monitoring |
|---|---|
| <!-- Add verification screenshot --> | <!-- Add fraud dashboard screenshot --> |

**Live Demo:** Add your deployed application URL here.

## How It Works

### 1. QR Code Generation
- Merchant logs into the application.
- Enters the payment amount in Indian Rupees (₹).
- The system generates a unique order ID and payment token.
- A QR code is created with a 30-minute validity period.
- The QR code and payment link can be shared with customers.

### 2. Customer Payment
- Customer scans the QR code or enters the payment token.
- The system validates the token, expiry time, and usage status.
- Valid payment requests proceed through the application payment workflow.
- Transaction information is stored in the database.
- The QR code is marked as used to prevent duplicate processing.

### 3. Screenshot Verification
- Merchant uploads a payment confirmation screenshot.
- Tesseract.js extracts the text from the image.
- The system identifies the transaction ID and payment amount.
- Extracted information is compared against stored transaction records.
- The verification result indicates whether the transaction details match.

### 4. Fraud Detection and Risk Assessment

The fraud detection engine evaluates suspicious activities using predefined validation rules.

| Fraud Scenario | Detection Method |
|---|---|
| Invalid Token | Token does not exist in the database |
| Duplicate Payment | Previously used QR token is reused |
| Expired QR | QR validity period has elapsed |
| Fake Transaction ID | Transaction ID cannot be found in server records |
| Screenshot Mismatch | Extracted amount differs from the recorded amount |
| Duplicate Screenshot | Previously submitted or visually similar screenshot is detected |
| Repeated Failed Attempts | Multiple suspicious attempts occur within a defined time window |

### 5. Fraud Risk Scoring

Each triggered detection rule contributes points to an overall risk score between 0 and 100.

| Score | Risk Level | Recommended Action |
|---|---|---|
| 0–29 | Low | Normal processing |
| 30–59 | Medium | Flag for review |
| 60–100 | High | Block suspicious activity and generate an alert |

The risk score represents a rule-based assessment, not a statistical probability of fraud.

### 6. Fraud Monitoring
Merchants can monitor:
- Total suspicious attempts.
- High-risk and medium-risk incidents.
- Blocked attempts.
- Screenshot mismatches.
- Fraud type distribution.
- Recent fraud activity.

Real-time updates are provided through Supabase Realtime subscriptions.

## Technology Stack

| Category | Technology |
|---|---|
| Frontend | React.js, TypeScript |
| Styling | Tailwind CSS |
| Icons | Lucide React |
| Backend Services | Supabase |
| Database | PostgreSQL |
| Authentication | Supabase Authentication |
| OCR | Tesseract.js |
| QR Generation | QR Code Generation Library |
| QR Decoding | BarcodeDetector API, jsQR |
| Image Processing | HTML Canvas API |
| Real-Time Updates | Supabase Realtime |
| Database Security | Supabase Row Level Security |
| Build Tool | Vite |

## System Architecture

The application follows a component-based frontend architecture supported by Supabase services and a PostgreSQL database.

**Major components:**

1. React frontend – Merchant dashboard, customer payment interface, QR management, and screenshot verification.
2. Supabase services – Authentication, database operations, and real-time event subscriptions.
3. OCR pipeline – Image processing, text extraction, and transaction information identification.
4. Fraud detection engine – Validation rules, risk assessment, and incident generation.
5. PostgreSQL database – Merchant records, QR codes, transactions, and fraud logs.

## Database Structure

| Table | Responsibility |
|---|---|
| qr_codes | QR tokens, order IDs, amounts, expiry times, and usage status |
| transactions | Payment transaction records and customer details |
| fraud_logs | Suspicious activities and fraud incidents |
| screenshot_verifications | Screenshot verification attempts and results |
| product_presets | Saved merchant payment presets |

Row Level Security (RLS) is used to restrict access to merchant-specific records.

## Prerequisites

Before running the project, ensure you have:

- Node.js (LTS recommended)
- npm
- Git
- A Supabase account
- A configured Supabase project

## Installation and Setup

### 1. Clone the repository

```bash
git clone YOUR_REPOSITORY_URL
cd SecureQR
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Create a `.env` file in the root directory.

```env
VITE_SUPABASE_URL=your_supabase_project_url
VITE_SUPABASE_ANON_KEY=your_supabase_publishable_or_anon_key
```

Never expose your Supabase service-role key in frontend code.

### 4. Configure Supabase

- Create the required PostgreSQL tables.
- Configure database relationships.
- Enable Row Level Security.
- Apply the required RLS policies.
- Configure Supabase Authentication.
- Enable Realtime for the relevant tables.

### 5. Start the development server

```bash
npm run dev
```

The application will be available at:

```text
http://localhost:5173
```

### 6. Create a production build

```bash
npm run build
```

## Project Structure

The following is a representative structure; adjust it to match the actual repository.

```text
SecureQR/
│
├── public/
│
├── src/
│   ├── components/
│   │
│   ├── pages/
│   │   ├── Dashboard.tsx
│   │   ├── GenerateQR.tsx
│   │   ├── CustomerPaymentPage.tsx
│   │   ├── ScreenshotVerifyPage.tsx
│   │   ├── FraudAlerts.tsx
│   │   ├── Transactions.tsx
│   │   └── MyQRCodes.tsx
│   │
│   ├── lib/
│   │   ├── ocrPipeline.ts
│   │   └── supabase.ts
│   │
│   ├── hooks/
│   ├── assets/
│   ├── App.tsx
│   └── main.tsx
│
├── .env.example
├── package.json
├── vite.config.ts
└── README.md
```

## Testing and Validation

The application should be validated using the following scenarios:

| Test Case | Expected Result |
|---|---|
| Valid QR token | Payment workflow proceeds |
| Invalid token | Request rejected and incident logged |
| Duplicate payment | Second payment blocked |
| Expired QR | Payment request rejected |
| Valid transaction screenshot | Verification succeeds |
| Incorrect screenshot amount | Mismatch detected and logged |
| Invalid transaction ID | Verification rejected |
| Duplicate screenshot | Similarity check flags the submission |
| Repeated failed attempts | Risk score increases |
| Real-time fraud event | Merchant receives an alert |

## Security Considerations

- Supabase Authentication for merchant access.
- Row Level Security for merchant-specific data isolation.
- Server-side validation for critical payment operations.
- Single-use QR code validation.
- Expiry checks for payment requests.
- Database-backed transaction verification.
- Fraud incident logging and investigation records.
- Protection against duplicate payment processing.

## Limitations

- The current payment workflow records transactions within the application; actual UPI or bank settlement confirmation requires integration with a payment gateway or authorized verification API.
- Similarity-based screenshot detection may require manual investigation.

## Future Enhancements

- Integration with verified UPI payment gateway APIs.
- Machine learning-based fraud detection.
- Advanced image manipulation detection.
- Enhanced fraud analytics and reporting.
- Automated merchant notifications.
- Improved transaction anomaly detection.

## License
Licensed by MIT

## Author
Chandni Maithil 


