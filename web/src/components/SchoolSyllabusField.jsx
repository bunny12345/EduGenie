import React, { useState } from 'react';

const groups = [
  ['National boards', [
    'CBSE', 'CISCE (ICSE / ISC)', 'NIOS',
  ]],
  ['State and union territory boards', [
    'Andhra Pradesh State Board', 'Assam State Board', 'Bihar School Examination Board',
    'Chhattisgarh State Board', 'Delhi Board of School Education', 'Goa State Board',
    'Gujarat State Board', 'Haryana State Board', 'Himachal Pradesh State Board',
    'Jammu and Kashmir State Board', 'Jharkhand Academic Council', 'Karnataka State Board',
    'Kerala State Board', 'Madhya Pradesh State Board', 'Maharashtra State Board',
    'Manipur State Board', 'Meghalaya Board of School Education', 'Mizoram State Board',
    'Nagaland Board of School Education', 'Odisha State Board', 'Punjab School Education Board',
    'Rajasthan State Board', 'Tamil Nadu State Board', 'Telangana State Board',
    'Tripura Board of Secondary Education', 'Uttar Pradesh State Board',
    'Uttarakhand Board of School Education', 'West Bengal State Board',
  ]],
  ['State open schooling', [
    'Andhra Pradesh Open School Society', 'Bihar Board of Open Schooling and Examination',
    'Chhattisgarh State Open School', 'Haryana Open School', 'Jammu and Kashmir State Open School',
    'Karnataka Open School', 'Kerala State Open School', 'Madhya Pradesh State Open School',
    'Rajasthan State Open School', 'Telangana Open School Society',
    'Uttar Pradesh State Open School', 'West Bengal Council of Rabindra Open Schooling',
    'Board of Open Schooling and Skill Education, Sikkim',
  ]],
  ['Other Indian boards', [
    'Assam Sanskrit Board', 'Bihar Sanskrit Shiksha Board', 'Bihar State Madrasa Education Board',
    'Chhattisgarh Sanskrit Board', 'Chhattisgarh Madrasa Board',
    'Maharishi Patanjali Sanskrit Sansthan', 'Uttar Pradesh Board of Secondary Sanskrit Education',
    'West Bengal Board of Madrasa Education',
  ]],
];

const knownSyllabi = new Set(groups.flatMap(([, options]) => options));
const other = '__other__';

export default function SchoolSyllabusField({ value, onChange, required = false, disabled = false }) {
  const [custom, setCustom] = useState(Boolean(value && !knownSyllabi.has(value)));

  function choose(event) {
    const selected = event.target.value;
    setCustom(selected === other);
    onChange(selected === other ? '' : selected);
  }

  return (
    <>
      <label>Syllabus
        <select className="eg-owner-syllabus-select" required={required} disabled={disabled}
          value={custom ? other : value} onChange={choose}>
          <option value="">Select a syllabus</option>
          {groups.map(([group, options]) => (
            <optgroup key={group} label={group}>
              {options.map((option) => <option key={option} value={option}>{option}</option>)}
            </optgroup>
          ))}
          <option value={other}>Other Indian syllabus (specify)</option>
        </select>
      </label>
      {custom ? (
        <label>Specify syllabus
          <input required maxLength={160} pattern=".*\S.*" disabled={disabled} value={value}
            onChange={(event) => onChange(event.target.value)} />
        </label>
      ) : null}
    </>
  );
}
