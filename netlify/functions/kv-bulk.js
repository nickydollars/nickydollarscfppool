// Returns every Store row whose Key starts with ?prefix=, in ONE request from the browser.
// Also surfaces Airtable errors (bad token, rate limit) instead of silently returning nothing.
exports.handler = async (event) => {
  try {
    const prefix = (event.queryStringParameters && event.queryStringParameters.prefix) || '';
    const base = process.env.AIRTABLE_BASE_ID;
    const token = process.env.AIRTABLE_TOKEN;
    const records = [];
    let offset;
    do {
      const url = `https://api.airtable.com/v0/${base}/Store?pageSize=100${offset ? `&offset=${offset}` : ''}`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok || data.error) {
        return { statusCode: 502, body: JSON.stringify({ error: 'Airtable: ' + JSON.stringify(data.error || res.status) }) };
      }
      (data.records || []).forEach((r) => {
        if (r.fields.Key && r.fields.Key.startsWith(prefix)) records.push({ key: r.fields.Key, value: r.fields.Value });
      });
      offset = data.offset;
    } while (offset);
    return { statusCode: 200, body: JSON.stringify({ records }) };
  } catch (err) {
    return { statusCode: 500, body: JSON.stringify({ error: String(err) }) };
  }
};
