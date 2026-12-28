# Open Coupons

A Firefox and Chrome extension for trying known coupon codes at checkout and keeping the code with the lowest total.

## Screenshots

![Open Coupons search results for nike.com on the live site](docs/images/coupon-search.png)

![Open Coupons applying the lowest-price code on a mock checkout](docs/images/checkout-demo.png)

## Features

- [Search the public coupon database](https://bryceaspringfield.github.io/open-coupons/) by store, code, or offer text.
- Let the extension find the coupon field, try codes, and apply the best code. An applied coupon is removed before each try and put back if nothing beats it.
- Codes shown on a store's own pages are picked up and tried first.
- Submit a working code from the popup.
- See listed price errors in the extension popup when the price error feed is available.

## Load locally

- In Firefox, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select [`manifest.json`](20_extension/code/extension/manifest.json).
- In Chrome, open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select [`20_extension/code/extension/`](20_extension/code/extension/).

## Data and privacy

- The site and extension download the database and look up stores in the browser. The database records the source and last-seen date for each code.
- Sources include Capital One Shopping, CouponFollow, Coupons.com, Groupon, Honey, PromoCodes.com, RetailMeNot, and SimplyCodes.
- Submitting a code is the user's choice. It opens a filled-in issue on the public GitHub project, which shows the user's GitHub name.
- `10_seed/code/refresh.sbatch` reads store front pages, takes in submitted codes, rebuilds the database, and publishes it.

## Layout

| Path | Contents |
| --- | --- |
| [`10_seed/code/`](10_seed/code/) | Collect and merge coupon listings |
| [`20_extension/code/`](20_extension/code/) | Extension and mock checkout tests |
| [`99_overall/writeup/site/`](99_overall/writeup/site/) | Public search site and database |

## License

- [MIT](LICENSE): anyone may use, copy, change, share, and sell it, keeping the license notice.
- Credit is appreciated but not required.
