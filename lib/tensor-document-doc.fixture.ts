import { gunzipSync } from "node:zlib";

/** A Word 97 file: a title in blue, words in bold and italics, a table, a line in the middle. */
export const OLD = gunzipSync(
  Buffer.from(
    [
      "H4sIAAAAAAAC/+2cXWhcRRTH//fuJrsbm2QTa7pNtW7joqKhrB9RkSKJ1lSj/bAJ6Guar13IR4mJZl8klAq+aRGqDxVpaX2pCNpSEB/c9qE+WYMQwWAlah8UisaKDxWa9X/mzm5uNv3Y",
      "hGITc36Xc2fOzJ0z987M3XvmcmcnvqmZPvxp/U8o4ikEMJuLoNyX5lA25ZUocI9Nm83lcpIUp+SUFcXFY6dth87Ufun1cg071ZGOD4aAKnQTXIM6OQDtY57sw/XJ5apvGM/Tb/ZHrHYE",
      "N0aOWYvSOUVZQzljwzx/UH7HreM8b6m4O6dPUe6Astw5VzSOFGX5044eDOM1pNHFWByd6KPew22AMogRVKIDKZPXa9LjPPZV7j+KNyHJrdHskyZ90Fjo59bI2F7G0+hmbABDxlaKORls",
      "ps0IGuIRtDJ/mNZGeIzkioW+Qq6cW5cp2V2Uv71gL4QWY33U6CFu21lrhuHD5qwkpZ3l+pjfY+x4Z/miudIh1l25ugcAn/MJypOUNspuyiuUMcoblIOUQ5RTlDOUbylTlAvWP/jr4oXz",
      "k+e+yn7+2fGjHxx8+3/WOGt2tgXwEuWZtvg8LbZELb50rdqvPRZ2rpPbVJwbm9OaJffpByJ7U+u39KI63/9jvj6e8PXzz76+/sffNH/7lV/9yi9+5Ue/kvUrXxQ7YwXe9ysHlsMdEkg4",
      "a482Oy0JbKTTm3DWJZzwd0nQS5uOZjeN84iw48yTq6UhaArTylzsZtsTF6R6/4Rbsz95hWrl2TDcHzBBy2V0j71rMLGPzdEVeT9fWZU42gSrm1o+Aio4DNIMXQTM9ijQ/GfOlZA/Dzvo",
      "JQ3Tx+o0c3LXzLLlsSaPlF32sTLwXCS40PYWtDRfyh1mKG8KttL/6qWVUdoRf28X48PW3+ykr5hiWqv164rZZ98TyHsms7e/WkH7+yzxMl9c3lq50XmFvTdZUmBb+TslDfsONoo4weLs",
      "7mD4OsPdPEFpikHmN9GOW5KLnWGZPSwpDfhIibW3sFnSttEfL7HMNp6ldFafKSkv5IJIht+KYUYeACljY+qF/ntFFt79jtGDCESdBan5lHgAM1G9a5bIsfJs6CROYhy1yZtvXcZiw9xt",
      "yH4Ka5MriqIoiqIoijLHLGfUwYqFs0tJmX7zw0uXd6aixw+E8eB9J76XOUvM5olE7aTjtyvajoqiKIqiKIqiKIqyUuf/7uTXk4c2b4i++x7n/42XP9H5v6IoiqIoiqIoiqKsTBw7hw/A",
      "+zhevqKXL+VD8P7XIQJZJATcBm91s6yWrKJU2/wayBoC4HZ4q+9lpXodZZ3NX8+wnrKBciflLspGyt02X6TBF5/Vv2T4T5EFDUNmPcazZuXFMDKLGj91KHPytmQMlUe8JRFZL7v1amUS",
      "lHEbfwgd6MQe9KNnSeO3iqPXfz2llDGfxdtVDC+bBRPd2MqwC6OFVc+lUg9XVuJhMfXDV38Z2k2tA2Y1TAbPs/bewoqbEaTNiphrcz/rd+29W2r90Xn1F1/54s7nCda/2PaP+epXFEVR",
      "bg3/AmeMyHgATAAA",
    ].join(""),
    "base64",
  ),
);
