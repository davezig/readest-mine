require("spec_helper")
require("spec.koreader_stubs")
-- syncannotations_spec swaps ffi/sha2's preload for its own; pin the stub
-- whose md5 returns "md5:" .. input, so the hashed text can be checked.
package.loaded["ffi/sha2"] = {
    md5 = function(s) return "md5:" .. s end,
    base64_to_bin = function(s) return s end,
}
package.loaded["readest_epubfingerprint"] = nil
local Fingerprint = require("readest_epubfingerprint")

-- Fork: the content fingerprint that pairs a ReadAloud EPUB3 with the same
-- file without its audio. It must match computeContentFingerprint in the
-- app (src/services/sync/file/pairing.ts).

local function le16(n) return string.char(n % 256, math.floor(n / 256) % 256) end
local function le32(n)
    return string.char(n % 256, math.floor(n / 256) % 256,
        math.floor(n / 65536) % 256, math.floor(n / 16777216) % 256)
end

-- A zip with stored (uncompressed) entries: { { name = ..., data = ... } }.
local function writeZip(path, entries, comment)
    local out, central = {}, {}
    local offset = 0
    for _, e in ipairs(entries) do
        local header = "PK\3\4" .. le16(20) .. le16(0) .. le16(0) .. le16(0) .. le16(0)
            .. le32(0) .. le32(#e.data) .. le32(#e.data) .. le16(#e.name) .. le16(0) .. e.name
        out[#out + 1] = header .. e.data
        central[#central + 1] = "PK\1\2" .. le16(20) .. le16(20) .. le16(0) .. le16(0)
            .. le16(0) .. le16(0) .. le32(0) .. le32(#e.data) .. le32(#e.data)
            .. le16(#e.name) .. le16(0) .. le16(0) .. le16(0) .. le16(0) .. le32(0)
            .. le32(offset) .. e.name
        offset = offset + #header + #e.data
    end
    local cd = table.concat(central)
    comment = comment or ""
    local eocd = "PK\5\6" .. le16(0) .. le16(0) .. le16(#entries) .. le16(#entries)
        .. le32(#cd) .. le32(offset) .. le16(#comment) .. comment
    local f = assert(io.open(path, "wb"))
    f:write(table.concat(out) .. cd .. eocd)
    f:close()
end

local function tmpPath(name)
    return os.tmpname() .. "-" .. name
end

local OPF = [[<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item href='Text/ch%202.xhtml' id='c2' media-type="application/xhtml+xml" />
    <item id="audio" href="../Audio/a.mp3" media-type="audio/mpeg"/>
    <item id="nav" href="nav.xhtml?x=1#t" properties="nav" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
    <itemref idref="missing"/>
    <itemref idref="c2" linear="no"/>
  </spine>
</package>]]

describe("Fingerprint.resolveHref", function()
    it("resolves against the OPF's folder", function()
        assert.are.equal("OEBPS/Text/ch1.xhtml", Fingerprint.resolveHref("Text/ch1.xhtml", "OEBPS/content.opf"))
    end)
    it("applies .. and . and drops query and fragment", function()
        assert.are.equal("Audio/a.mp3", Fingerprint.resolveHref("../Audio/./a.mp3", "OEBPS/content.opf"))
        assert.are.equal("OEBPS/nav.xhtml", Fingerprint.resolveHref("nav.xhtml?x=1#t", "OEBPS/content.opf"))
    end)
    it("percent-decodes, as foliate-js's section ids are", function()
        assert.are.equal("OEBPS/Text/ch 2.xhtml", Fingerprint.resolveHref("Text/ch%202.xhtml", "OEBPS/content.opf"))
    end)
    it("handles an OPF at the zip root and absolute hrefs", function()
        assert.are.equal("ch1.xhtml", Fingerprint.resolveHref("ch1.xhtml", "content.opf"))
        assert.are.equal("x/ch1.xhtml", Fingerprint.resolveHref("/x/ch1.xhtml", "OEBPS/content.opf"))
    end)
end)

describe("Fingerprint.spinePaths", function()
    it("lists spine items in order, skipping ones missing from the manifest", function()
        assert.same({ "OEBPS/Text/ch1.xhtml", "OEBPS/Text/ch 2.xhtml" },
            Fingerprint.spinePaths(OPF, "OEBPS/content.opf"))
    end)
    it("reads prefixed tags and entities", function()
        local opf = '<opf:manifest><opf:item id="a" href="a&amp;b.xhtml"/></opf:manifest>'
            .. '<opf:spine><opf:itemref idref="a"/></opf:spine>'
        assert.same({ "a&b.xhtml" }, Fingerprint.spinePaths(opf, "content.opf"))
    end)
end)

describe("Fingerprint.compute", function()
    it("hashes the same lines as the app", function()
        -- The spec helper's md5 returns "md5:" .. input. The app's test checks
        -- md5 of this exact text is 60a4591448f4e0bd56d8a8949f7939d9.
        local fp = Fingerprint.compute({ "OEBPS/ch1.xhtml", "OEBPS/ch2.xhtml" },
            { ["OEBPS/ch1.xhtml"] = 1200, ["OEBPS/ch2.xhtml"] = 3400 })
        assert.are.equal("md5:OEBPS/ch1.xhtml\t1200\nOEBPS/ch2.xhtml\t3400", fp)
    end)
    it("is nil when a size is unknown or zero, like the app", function()
        assert.is_nil(Fingerprint.compute({ "a.xhtml" }, {}))
        assert.is_nil(Fingerprint.compute({ "a.xhtml" }, { ["a.xhtml"] = 0 }))
        assert.is_nil(Fingerprint.compute({}, {}))
    end)
end)

describe("Fingerprint.readZipSizes", function()
    it("reads every entry's uncompressed size from the central directory", function()
        local path = tmpPath("book.epub")
        writeZip(path, {
            { name = "mimetype", data = "application/epub+zip" },
            { name = "OEBPS/Text/ch1.xhtml", data = string.rep("x", 1200) },
            { name = "OEBPS/Text/ch 2.xhtml", data = string.rep("y", 34) },
        }, "a zip comment")
        local sizes = Fingerprint.readZipSizes(path)
        os.remove(path)
        assert.are.equal(20, sizes["mimetype"])
        assert.are.equal(1200, sizes["OEBPS/Text/ch1.xhtml"])
        assert.are.equal(34, sizes["OEBPS/Text/ch 2.xhtml"])
    end)
    it("is nil for a file that isn't a zip", function()
        local path = tmpPath("not.epub")
        local f = assert(io.open(path, "wb")); f:write("hello"); f:close()
        local sizes = Fingerprint.readZipSizes(path)
        os.remove(path)
        assert.is_nil(sizes)
    end)
end)

describe("Fingerprint.forDocument", function()
    local function ui(file, files, state)
        local saved = { readest_sync = state }
        return {
            document = {
                file = file,
                getDocumentFileContent = function(_, name) return files[name] end,
            },
            doc_settings = {
                readSetting = function(_, key) return saved[key] end,
                saveSetting = function(_, key, value) saved[key] = value end,
            },
            saved = saved,
        }
    end

    it("fingerprints the open EPUB and remembers it", function()
        local path = tmpPath("book.epub")
        writeZip(path, {
            { name = "OEBPS/Text/ch1.xhtml", data = string.rep("x", 12) },
            { name = "OEBPS/Text/ch 2.xhtml", data = string.rep("y", 34) },
        })
        local u = ui(path, {
            ["META-INF/container.xml"] = '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>',
            ["OEBPS/content.opf"] = OPF,
        })
        local fp = Fingerprint.forDocument(u)
        os.remove(path)
        assert.are.equal("md5:OEBPS/Text/ch1.xhtml\t12\nOEBPS/Text/ch 2.xhtml\t34", fp)
        assert.are.equal(fp, u.saved.readest_sync.content_fingerprint_v1)
    end)

    it("uses the remembered value without reading the file", function()
        local u = ui("/books/gone.epub", {}, { content_fingerprint_v1 = "cached" })
        assert.are.equal("cached", Fingerprint.forDocument(u))
    end)

    it("is nil for other formats", function()
        assert.is_nil(Fingerprint.forDocument(ui("/books/a.pdf", {})))
    end)
end)
