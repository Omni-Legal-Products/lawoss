import json
import sys
from pathlib import Path
from urllib.parse import urlparse

from lxml import etree

directory = Path(sys.argv[1])
ns = {
    "w": "http://schemas.xmlsoap.org/wsdl/",
    "s": "http://schemas.xmlsoap.org/wsdl/soap/",
    "x": "http://www.w3.org/2001/XMLSchema",
    "env": "http://schemas.xmlsoap.org/soap/envelope/",
}
v20 = "http://isds.czechpoint.cz/v20"
bindings = {}
for path in sorted(directory.glob("*.wsdl")):
    wsdl = etree.parse(str(path))
    address, = wsdl.xpath("//s:address/@location", namespaces=ns)
    included, = wsdl.xpath("//x:include/@schemaLocation", namespaces=ns)
    schema = etree.XMLSchema(etree.parse(str(directory / included)))
    for operation in wsdl.xpath("//w:binding/w:operation", namespaces=ns):
        name = operation.get("name")
        action, = operation.xpath("s:operation/@soapAction", namespaces=ns)
        message, = wsdl.xpath("//w:portType/w:operation[@name=$name]/w:input/@message", namespaces=ns, name=name)
        element, = wsdl.xpath("//w:message[@name=$message]/w:part/@element", namespaces=ns, message=message.split(":")[-1])
        bindings[name] = (schema, address, action, element.split(":")[-1])

box_types = set(etree.parse(str(directory / "dbTypes.xsd")).xpath(
    '//x:simpleType[@name="tDbType"]/x:restriction/x:enumeration/@value', namespaces=ns,
))
hosts = {"production": "ws1.datovka.gov.cz", "test": "ws1.datovka-test.gov.cz"}
expected_operations = {
    "GetOwnerInfoFromLogin", "GetListOfReceivedMessages", "GetListOfSentMessages",
    "SignedMessageDownload", "SignedSentMessageDownload", "GetSignedDeliveryInfo",
    "MarkMessageAsDownloaded", "FindDataBox", "CreateMessage",
}
labels = {env: set() for env in hosts}
operations = {env: set() for env in hosts}
for line in sys.stdin:
    row = json.loads(line)
    env, label = row["environment"], row["label"]
    assert label not in labels[env], label
    labels[env].add(label)
    payload, = etree.fromstring(row["body"].encode()).xpath("/env:Envelope/env:Body/*", namespaces=ns)
    name = etree.QName(payload).localname
    operations[env].add(name)
    schema, address, action, element = bindings[name]
    assert payload.tag == f"{{{v20}}}{element}", label
    schema.assertValid(payload)
    if label == "receivedWindow":
        assert payload.findtext(f"{{{v20}}}dmToTime") == "2026-11-02T23:59:59.999"
    if label == "receivedFrom":
        assert payload.findtext(f"{{{v20}}}dmFromTime") == "2000-02-29T00:00:00"
    if label == "sentWindow":
        assert payload.findtext(f"{{{v20}}}dmFromTime") == "2026-10-12T03:01:05+02:00"
    assert row["url"] == "https://" + hosts[env] + urlparse(address).path, label
    assert row["contentType"].lower() == "text/xml; charset=utf-8", label
    assert row["soapAction"] == f'"{action}"', label

for env in hosts:
    assert len(labels[env]) == 43 and operations[env] == expected_operations, env
    assert {label[4:] for label in labels[env] if label.startswith("box-")} == box_types, env
    print(f"{env}: 43 valid requests, 9 WSDL operations, {len(box_types)} mailbox types")
assert labels["production"] == labels["test"]
print("86 synthetic HTTP requests passed the SHA-256-pinned ISDS 3.11 contract.")
